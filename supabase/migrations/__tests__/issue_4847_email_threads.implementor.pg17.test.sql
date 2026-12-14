-- Issue #4847 M38: email threads on the host card, replies in the same thread and the signature picked -- implementor suite.
-- Harness copied from issue_4847_email_senders (same helpers). Everything rolls back. Fake people, example.test addresses.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-THREAD-STAFF-ONLY | issue #4847 | a card's email threads and their bodies are read
--   only through the crm_ctx team check (Hosts and Creators area); nobody reads crm_email_thread_reads directly;
--   a reply target must be an email on the same card.
--
--   META     the service keeps the signature used (none or a usemingla.com address, never HTML) and the email's
--            own Message-ID; a person cannot.
--   THREADS  the card's threads newest first (subject, count, last message, who, state); opening marks it read
--            for that person; new reply, needs a reply, replied; outsiders and anon are refused.
--   THREAD   one thread by any email in it: every message in order with body, attachments, who sent ours, the
--            From mailbox and the signature.
--   REPLY    the reply target is only an email on the same card.
--   SETUP    a setup request keeps the signature picked; reminders read it back with the shared mailboxes.
--
-- FAILS-ON-REVERT: without M38 the functions and columns do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48473800-0000-4000-c000-000000000001', 'm38-owner@usemingla.com'),
  ('kemi', '48473800-0000-4000-c000-000000000003', 'm38-growth@usemingla.com'),
  ('nobody', '48473800-0000-4000-c000-000000000005', 'm38-nobody@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m38-owner@usemingla.com', 'owner', 'active', now());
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
create function pg_temp.host(p_k text, p_name text, p_email text) returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, 'contacted', 'm38-owner@usemingla.com', 'm38-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm38-growth@usemingla.com', 'm38-owner@usemingla.com');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'm38-owner@usemingla.com');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;

create function pg_temp.send(p_rec text, p_id uuid, p_gmail text, p_thread text, p_subject text, p_body text, p_by text default 'm38-growth@usemingla.com')
returns text language sql as $fn$
  select pg_temp.svc(format('select public.outreach_email_log_gmail(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L, %L)::text',
    p_id, pg_temp.id(p_rec), 'tunde@m38-lantern.example.test', p_by, 'info@usemingla.com', p_subject, p_body, p_gmail, p_thread)) $fn$;
create function pg_temp.ingest(p_gmail text, p_thread text, p_at timestamptz, p_subject text default 'Re: Your page') returns text
language sql as $fn$
  select pg_temp.svc(format('select public.gmail_ingest_message(%L, %L::jsonb)::text', 'info@usemingla.com',
    jsonb_build_object('gmail_id', p_gmail, 'thread_id', p_thread, 'message_id', '<CA' || p_gmail || '@mail.example.test>',
      'from', 'Tunde Bello <tunde@m38-lantern.example.test>', 'to', jsonb_build_array('info@usemingla.com'), 'subject', p_subject,
      'body', 'Thanks, here is our menu.', 'sent_at', p_at, 'attachment_names', jsonb_build_array('menu.pdf')))) $fn$;
create function pg_temp.threads(p_who text, p_rec text) returns jsonb language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_card_email_threads(%L::uuid)::text', pg_temp.id(p_rec)))::jsonb $fn$;
create function pg_temp.thread(p_who text, p_email uuid) returns text language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_card_email_thread(%L::uuid)::text', p_email)) $fn$;

-- ───────────────────────────── SEND + META ─────────────────────────────
do $t$
declare v_first uuid := pg_temp.keep('first', gen_random_uuid()); e public.crm_email_log;
begin
  perform pg_temp.host('h1', 'M38 Lantern Room', 'tunde@m38-lantern.example.test');
  perform pg_temp.host('h2', 'M38 Other Host', 'other@m38-other.example.test');
  perform pg_temp.send('h1', v_first, '18c0ffee381', '18c0ffee381', 'Your page', E'Hi Tunde,\n\nYour page is ready.');
  update public.crm_email_log set sent_at = now() - interval '3 hours' where id = v_first;
  perform pg_temp.lk('META', 'a person cannot write the send''s signature',
    pg_temp.person('kemi', format('select public.outreach_email_sent_meta(%L::uuid, %L, null)::text', v_first, 'info@usemingla.com')), 'ERR:42501:%');
  perform pg_temp.svc(format('select public.outreach_email_sent_meta(%L::uuid, %L, %L)::text', v_first, 'Info@UseMingla.com', '<sent-381@mail.gmail.com>'));
  select * into e from public.crm_email_log where id = v_first;
  perform pg_temp.chk('META', 'the service keeps the signature (lower case) and the email''s own Message-ID',
    e.signature_address || '|' || e.message_id, 'info@usemingla.com|<sent-381@mail.gmail.com>');
  perform pg_temp.svc(format('select public.outreach_email_sent_meta(%L::uuid, %L, %L)::text', v_first, '<div>html</div>', 'not an id'));
  select * into e from public.crm_email_log where id = v_first;
  perform pg_temp.chk('META', 'HTML is never a signature and a malformed Message-ID is ignored',
    e.signature_address || '|' || e.message_id, 'info@usemingla.com|<sent-381@mail.gmail.com>');
  perform pg_temp.lk('META', 'the column refuses anything but none or a usemingla.com address',
    pg_temp.try(format('update public.crm_email_log set signature_address = %L where id = %L', 'x@example.test', v_first)), 'ERR:23514:%');
end;
$t$;

-- ───────────────────────────── THREADS ─────────────────────────────
do $t$
declare v jsonb; t jsonb;
begin
  perform pg_temp.chk('THREADS', 'their reply lands in the same thread (gmail-sync)',
    pg_temp.ingest('18c0ffee382', '18c0ffee381', now() - interval '2 hours')::jsonb->>'logged', '1');
  perform pg_temp.ingest('18c0ffee390', '18c0ffee390', now() - interval '5 hours', 'Another question');
  v := pg_temp.threads('kemi', 'h1');
  perform pg_temp.chk('THREADS', 'two threads, newest first', jsonb_array_length(v->'threads')::text || '|' || (v->'threads'->0->>'count') || '|' || (v->'threads'->1->>'count'), '2|2|1');
  t := v->'threads'->0;
  perform pg_temp.chk('THREADS', 'the thread: first subject, last message from them, a new reply',
    (t->>'subject') || '|' || (t->>'last_direction') || '|' || (t->>'last_who') || '|' || (t->>'state') || '|' || (t->>'replied'),
    'Your page|inbound|tunde@m38-lantern.example.test|new_reply|true');
  perform pg_temp.chk('THREADS', 'it opens by an email id (never a Gmail id)',
    ((t->>'open_id')::uuid = (select id from public.crm_email_log where gmail_id = '18c0ffee382'))::text, 'true');
  perform pg_temp.chk('THREADS', 'opening marks it read for that person only',
    pg_temp.person('kemi', format('select public.crm_card_email_thread_read(%L::uuid)::text', t->>'open_id'))::jsonb->>'read', 'true');
  perform pg_temp.chk('THREADS', 'read: it needs a reply (for them); still new for the owner',
    (pg_temp.threads('kemi', 'h1')->'threads'->0->>'state') || '|' || (pg_temp.threads('seth', 'h1')->'threads'->0->>'state'), 'needs_reply|new_reply');
  perform pg_temp.send('h1', pg_temp.keep('reply', gen_random_uuid()), '18c0ffee383', '18c0ffee381', 'Re: Your page', 'Great, thanks!', 'm38-owner@usemingla.com');
  perform pg_temp.chk('THREADS', 'our reply: replied, by the owner, three messages',
    (pg_temp.threads('kemi', 'h1')->'threads'->0->>'state') || '|' || (pg_temp.threads('kemi', 'h1')->'threads'->0->>'last_who') || '|' || (pg_temp.threads('kemi', 'h1')->'threads'->0->>'count'),
    'replied|' || public.ops_name('m38-owner@usemingla.com') || '|3');
  perform pg_temp.chk('THREADS', 'a card with no email has no threads', (pg_temp.threads('kemi', 'h2')->'threads')::text, '[]');
  perform pg_temp.lk('THREADS', 'someone outside the team cannot list them', pg_temp.person('nobody', format('select public.crm_card_email_threads(%L::uuid)::text', pg_temp.id('h1'))), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('THREADS', 'anon cannot list them', pg_temp.try(format('set local role anon; select public.crm_card_email_threads(%L::uuid)', pg_temp.id('h1'))), 'ERR:42501:%');
  reset role;
  perform pg_temp.lk('THREADS', 'nobody reads the read marks directly',
    pg_temp.person('kemi', 'select count(*)::text from public.crm_email_thread_reads'), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── THREAD ─────────────────────────────
do $t$
declare v jsonb; m jsonb;
begin
  v := pg_temp.thread('kemi', pg_temp.id('first'))::jsonb;
  perform pg_temp.chk('THREAD', 'the card, its address and the subject',
    (v->'record'->>'name') || '|' || (v->'record'->>'email') || '|' || (v->>'subject'), 'M38 Lantern Room|tunde@m38-lantern.example.test|Your page');
  perform pg_temp.chk('THREAD', 'every message in order: we wrote, they replied, we replied',
    (select string_agg(x->>'direction', ',') from jsonb_array_elements(v->'messages') x), 'outbound,inbound,outbound');
  m := v->'messages'->0;
  perform pg_temp.chk('THREAD', 'ours: the body, who on the team sent it, the From mailbox, the signature',
    (m->>'body') || '|' || (m->>'sent_by') || '|' || (m->>'mailbox') || '|' || (m->>'signature'),
    E'Hi Tunde,\n\nYour page is ready.|' || public.ops_name('m38-growth@usemingla.com') || '|info@usemingla.com|info@usemingla.com');
  m := v->'messages'->1;
  perform pg_temp.chk('THREAD', 'theirs: from, to, the body and the attachment names; no signature, no sender',
    (m->>'from') || '|' || (m->'to'->>0) || '|' || (m->>'body') || '|' || (m->'attachments'->>0) || '|' || (m ? 'signature')::text || '|' || (m ? 'sent_by')::text,
    'tunde@m38-lantern.example.test|info@usemingla.com|Thanks, here is our menu.|menu.pdf|false|false');
  perform pg_temp.chk('THREAD', 'any email in the thread opens the same thread',
    (pg_temp.thread('kemi', pg_temp.id('reply'))::jsonb->'messages' = v->'messages')::text, 'true');
  perform pg_temp.lk('THREAD', 'an email that is not on a card', pg_temp.thread('kemi', gen_random_uuid()), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('THREAD', 'someone outside the team cannot read it', pg_temp.thread('nobody', pg_temp.id('first')), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('THREAD', 'nobody reads the bodies directly', pg_temp.person('kemi', 'select count(*)::text from public.crm_email_bodies'), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── REPLY ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('kemi', format('select public.crm_card_email_reply_target(%L::uuid, %L::uuid)::text', pg_temp.id('h1'),
    (select id from public.crm_email_log where gmail_id = '18c0ffee382')))::jsonb;
  perform pg_temp.chk('REPLY', 'the email a reply answers: its mailbox, Gmail thread, Message-ID and subject',
    (v->>'mailbox') || '|' || (v->>'thread_id') || '|' || (v->>'message_id') || '|' || (v->>'subject'),
    'info@usemingla.com|18c0ffee381|<CA18c0ffee382@mail.example.test>|Re: Your page');
  perform pg_temp.lk('REPLY', 'an email on another card is refused (no thread borrowed across cards)',
    pg_temp.person('kemi', format('select public.crm_card_email_reply_target(%L::uuid, %L::uuid)::text', pg_temp.id('h2'), pg_temp.id('first'))), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('REPLY', 'someone outside the team is refused',
    pg_temp.person('nobody', format('select public.crm_card_email_reply_target(%L::uuid, %L::uuid)::text', pg_temp.id('h1'), pg_temp.id('first'))), 'ERR:42501:forbidden:%');
end;
$t$;

-- ───────────────────────────── SETUP ─────────────────────────────
do $t$
declare v_req uuid := gen_random_uuid(); v jsonb;
begin
  insert into public.crm_upload_tokens (id, token_sha256, record_id, expires_at, created_by, kind, pack_version, link_code)
  values (v_req, repeat('a', 64), pg_temp.id('h1'), now() + interval '30 days', 'm38-growth@usemingla.com', 'setup', 1, 'M38abcdefghi');
  insert into public.outreach_email_senders (address, label, enabled, created_by) values ('info@usemingla.com', 'Mingla', true, 'm38-owner@usemingla.com')
  on conflict (address) do update set enabled = true;
  perform pg_temp.chk('SETUP', 'before a choice: null (reminders use the sender''s own)',
    pg_temp.svc(format('select public.setup_request_signature_get(%L::uuid)::text', v_req))::jsonb->>'signature', null);
  perform pg_temp.chk('SETUP', 'the request keeps the signature picked',
    pg_temp.svc(format('select public.setup_request_signature_set(%L::uuid, %L)', v_req, 'None')), 'none');
  v := pg_temp.svc(format('select public.setup_request_signature_get(%L::uuid)::text', v_req))::jsonb;
  perform pg_temp.chk('SETUP', 'reminders read it back with the shared mailboxes (where an alias''s signature is)',
    (v->>'signature') || '|' || (v->'hosts' ? 'info@usemingla.com')::text, 'none|true');
  perform pg_temp.lk('SETUP', 'a person cannot set it', pg_temp.person('kemi', format('select public.setup_request_signature_set(%L::uuid, %L)', v_req, 'none')), 'ERR:42501:%');
  perform pg_temp.lk('SETUP', 'a request that is not there', pg_temp.svc(format('select public.setup_request_signature_set(%L::uuid, %L)', gen_random_uuid(), 'none')), 'ERR:P0002:not_found:%');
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
  if v_all < 30 then raise exception '#4847 email threads implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 email threads implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 email threads implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
