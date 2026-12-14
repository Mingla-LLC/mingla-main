-- Issue #4847 M46: one conversation is one email thread, in Messages > Email and on the card -- implementor suite.
-- Harness copied from issue_4847_email_threads (same helpers). Everything rolls back. Fake people, example.test addresses.
--
-- MINGLA-INVARIANT: I-ONE-CONVERSATION-ONE-EMAIL-THREAD | issue #4847 | emails on one card with the same subject (Re: and Fwd: aside) and no Gmail thread id are one thread in Messages and on the card
--
--   KEY      crm_4847_thread_key (M47): Gmail's thread id when there is one; an email with none joins the Gmail
--            conversation on its card with the same subject, else the card and the subject without Re:/Fwd:; else the one email.
--   INBOX    admin_email_inbox: four connector emails of one conversation are one row (count 4, the newest email as
--            open_id, needs a reply when the newest is theirs); another subject on the same card is its own row; the
--            same subject on another card is its own row; an email not on a card has no open_id.
--   CARD     crm_card_email_threads and crm_card_email_thread follow the same key: one thread, every message oldest
--            first.
--
-- FAILS-ON-REVERT: without M46 each connector email is its own row (count 1) and INBOX fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474600-0000-4000-c000-000000000001', 'm46-owner@usemingla.com'),
  ('kemi', '48474600-0000-4000-c000-000000000003', 'm46-growth@usemingla.com'),
  ('nobody', '48474600-0000-4000-c000-000000000005', 'm46-nobody@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m46-owner@usemingla.com', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who = 'kemi';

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
create function pg_temp.host(p_k text, p_name text) returns uuid
language plpgsql as $fn$
declare v_id uuid := pg_temp.keep(p_k, gen_random_uuid());
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, 'contacted', 'm46-owner@usemingla.com', 'm46-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm46-growth@usemingla.com', 'm46-owner@usemingla.com');
  return v_id;
end;
$fn$;
create function pg_temp.mail(p_k text, p_record uuid, p_dir text, p_subject text, p_hours int, p_thread text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid := pg_temp.keep(p_k, gen_random_uuid());
begin
  insert into public.crm_email_log (id, record_id, message_id, matched_address, direction, mailbox, from_address, subject, snippet,
                                    sent_at, stage_at, logged_by, source, thread_id)
  values (v_id, p_record, 'm46-' || p_k || '@example.test', 'host-m46@example.test', p_dir, 'info@usemingla.com',
          CASE WHEN p_dir = 'inbound' THEN 'host-m46@example.test' ELSE 'info@usemingla.com' END,
          p_subject, 'words ' || p_k, now() - make_interval(hours => p_hours), 'contacted', 'm46-owner@usemingla.com', 'connector', p_thread);
  return v_id;
end;
$fn$;

-- ───────────────────────────── seed ─────────────────────────────
do $t$
declare h uuid; h2 uuid;
begin
  h := pg_temp.host('drive', 'Harmattan Club M46');
  h2 := pg_temp.host('lantern', 'Lantern Room M46');
  perform pg_temp.mail('a1', h, 'outbound', 'Harmattan Club drives on Mingla', 50);
  perform pg_temp.mail('a2', h, 'inbound', 'Re: Harmattan Club drives on Mingla', 40);
  perform pg_temp.mail('a3', h, 'outbound', 'RE: Re: Harmattan Club drives on Mingla', 30);
  perform pg_temp.mail('a4', h, 'inbound', 'Re:  harmattan club drives on mingla', 20);
  perform pg_temp.mail('b1', h, 'outbound', 'Your setup pack', 10);
  perform pg_temp.mail('c1', h2, 'outbound', 'Harmattan Club drives on Mingla', 5);
  -- #4847 M47: on this card a Gmail email with this subject would pull a1-a4 into its thread, so g1 sits off the card.
  perform pg_temp.mail('g1', null, 'outbound', 'Fwd: Harmattan Club drives on Mingla', 4, 'gmailthreadm46');
  perform pg_temp.mail('u1', null, 'inbound', 'Hello', 3);
end;
$t$;

-- ───────────────────────────── KEY ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('KEY', 'Re:, RE: Re: and case do not split a conversation',
    (select count(distinct public.crm_4847_thread_key(e))::text from public.crm_email_log e
      where e.id in (pg_temp.id('a1'), pg_temp.id('a2'), pg_temp.id('a3'), pg_temp.id('a4'))), '1');
  perform pg_temp.chk('KEY', 'off a card, Gmail''s thread id keys the email', (select public.crm_4847_thread_key(e) from public.crm_email_log e where e.id = pg_temp.id('g1')), 'gmailthreadm46');
  perform pg_temp.chk('KEY', 'another card is another thread',
    ((select public.crm_4847_thread_key(e) from public.crm_email_log e where e.id = pg_temp.id('a1'))
      = (select public.crm_4847_thread_key(e) from public.crm_email_log e where e.id = pg_temp.id('c1')))::text, 'false');
  perform pg_temp.chk('KEY', 'an email not on a card is its own thread',
    (select public.crm_4847_thread_key(e) from public.crm_email_log e where e.id = pg_temp.id('u1')), 'id:' || pg_temp.id('u1'));
end;
$t$;

-- ───────────────────────────── INBOX ─────────────────────────────
do $t$
declare v jsonb; r jsonb;
begin
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'all', 'M46', 100)::text$q$)::jsonb;
  select x into r from jsonb_array_elements(v->'items') x where x->>'open_id' = pg_temp.id('a4')::text;
  perform pg_temp.chk('INBOX', 'one conversation is one row: four emails, the newest opens it, theirs needs a reply',
    concat_ws('|', r->>'count', r->>'direction', r->>'name'), '4|inbound|Harmattan Club M46');
  perform pg_temp.chk('INBOX', 'none of its older emails is a row of its own',
    (select count(*)::text from jsonb_array_elements(v->'items') x
      where x->>'open_id' in (pg_temp.id('a1')::text, pg_temp.id('a2')::text, pg_temp.id('a3')::text)), '0');
  perform pg_temp.chk('INBOX', 'the card''s other subject and the other card are their own rows',
    (select string_agg(x->>'count', ',' order by x->>'subject', x->>'name') from jsonb_array_elements(v->'items') x
      where x->>'open_id' in (pg_temp.id('b1')::text, pg_temp.id('c1')::text)), '1,1');
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'needs_reply', 'M46', 100)::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'needs a reply lists the conversation once',
    (select count(*)::text from jsonb_array_elements(v->'items') x where x->>'name' = 'Harmattan Club M46'), '1');
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'unlinked', 'Hello', 100)::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'an email not on a card has no open_id (read only)',
    (select coalesce(x->>'open_id', '-') from jsonb_array_elements(v->'items') x where x->>'thread' = 'id:' || pg_temp.id('u1')), '-');
  perform pg_temp.lk('INBOX', 'someone outside the team is refused',
    pg_temp.person('nobody', $q$select public.admin_email_inbox('everyone', 'all', null, 100)::text$q$), 'ERR:%');
end;
$t$;

-- ───────────────────────────── CARD ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('kemi', format('select public.crm_card_email_threads(%L)::text', pg_temp.id('drive')))::jsonb;
  perform pg_temp.chk('CARD', 'the card lists the conversation once (plus its other subject)',
    (select string_agg(x->>'count', ',' order by (x->>'count')::int desc) from jsonb_array_elements(v->'threads') x), '4,1');
  v := pg_temp.person('kemi', format('select public.crm_card_email_thread(%L)::text', pg_temp.id('a1')))::jsonb;
  perform pg_temp.chk('CARD', 'opening any email shows every message, oldest first',
    (select string_agg(x->>'id', ',' order by n) from jsonb_array_elements(v->'messages') with ordinality t(x, n)),
    concat_ws(',', pg_temp.id('a1'), pg_temp.id('a2'), pg_temp.id('a3'), pg_temp.id('a4')));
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
  if v_all < 12 then raise exception '#4847 M46 one email thread recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M46 one email thread: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M46 one email thread: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
