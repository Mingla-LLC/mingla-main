-- Issue #4847 M39: a card's emails keep their real HTML -- implementor suite.
-- Harness copied from issue_4847_email_threads (same helpers). Everything rolls back. Fake people, example.test addresses.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-HTML-STAFF-ONLY | issue #4847 | an email's HTML is read only through the crm_ctx
--   team check (crm_card_email_thread, crm_card_email_html_source); only the service role writes it, and the first
--   HTML kept is never replaced.
--
--   KEEP     the service keeps an email's HTML once (first wins), its state (kept, text_only, too_large over 512 KB
--            in bytes, gone), attachments with sizes and the words when none were kept; a person cannot.
--   INGEST   gmail_ingest_message keeps html, html_state and attachments; over 512 KB: too_large, no HTML.
--   SOURCE   a teammate gets where an email is in Gmail (mailbox, id) and whether it can still be fetched;
--            outsiders and anon are refused; an email not on a card is not found.
--   THREAD   each message carries html, html_state, files (name, size; names alone before M39) and html_fetch.
--
-- FAILS-ON-REVERT: without M39 the columns and functions do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48473900-0000-4000-c000-000000000001', 'm39-owner@usemingla.com'),
  ('kemi', '48473900-0000-4000-c000-000000000003', 'm39-growth@usemingla.com'),
  ('nobody', '48473900-0000-4000-c000-000000000005', 'm39-nobody@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m39-owner@usemingla.com', 'owner', 'active', now());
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
  values (v_id, 'hosts', p_name, 'contacted', 'm39-owner@usemingla.com', 'm39-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm39-growth@usemingla.com', 'm39-owner@usemingla.com');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_email, public.crm_ident_key('email', p_email), 'm39-owner@usemingla.com');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;

create function pg_temp.send(p_rec text, p_id uuid, p_gmail text, p_thread text, p_subject text, p_body text, p_by text default 'm39-growth@usemingla.com')
returns text language sql as $fn$
  select pg_temp.svc(format('select public.outreach_email_log_gmail(%L::uuid, %L::uuid, null, %L, %L, %L, %L, %L, %L, %L)::text',
    p_id, pg_temp.id(p_rec), 'tunde@m39-lantern.example.test', p_by, 'info@usemingla.com', p_subject, p_body, p_gmail, p_thread)) $fn$;
create function pg_temp.ingest(p_gmail text, p_thread text, p_msg jsonb default '{}'::jsonb) returns text
language sql as $fn$
  select pg_temp.svc(format('select public.gmail_ingest_message(%L, %L::jsonb)::text', 'info@usemingla.com',
    jsonb_build_object('gmail_id', p_gmail, 'thread_id', p_thread, 'message_id', '<CA' || p_gmail || '@mail.example.test>',
      'from', 'Tunde Bello <tunde@m39-lantern.example.test>', 'to', jsonb_build_array('info@usemingla.com'), 'subject', 'Re: Your page',
      'body', 'Thanks, here is our menu.', 'sent_at', now() - interval '1 hour', 'attachment_names', jsonb_build_array('menu.pdf')) || p_msg)) $fn$;
create function pg_temp.body(p_id uuid) returns public.crm_email_bodies language sql as $fn$
  select * from public.crm_email_bodies where email_id = p_id $fn$;
create function pg_temp.keep_html(p_id uuid, p_html text, p_state text default null, p_att jsonb default null, p_text text default null) returns text
language sql as $fn$
  select pg_temp.svc(format('select public.crm_email_html_keep(%L::uuid, %L, %L, %L::jsonb, %L)::text', p_id, p_html, p_state, p_att, p_text)) $fn$;
create function pg_temp.thread(p_who text, p_email uuid) returns jsonb language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_card_email_thread(%L::uuid)::text', p_email))::jsonb $fn$;
create function pg_temp.source(p_who text, p_email uuid) returns text language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_card_email_html_source(%L::uuid)::text', p_email)) $fn$;

-- ───────────────────────────── KEEP ─────────────────────────────
do $t$
declare v_first uuid := pg_temp.keep('first', gen_random_uuid()); b public.crm_email_bodies;
begin
  perform pg_temp.host('h1', 'M39 Lantern Room', 'tunde@m39-lantern.example.test');
  perform pg_temp.send('h1', v_first, '18c0ffee391', '18c0ffee391', 'Your page', E'Hi Tunde,\n\nYour page is ready.');
  update public.crm_email_log set sent_at = now() - interval '3 hours' where id = v_first;
  perform pg_temp.lk('KEEP', 'a person cannot keep HTML',
    pg_temp.person('kemi', format('select public.crm_email_html_keep(%L::uuid, %L)::text', v_first, '<p>x</p>')), 'ERR:42501:%');
  perform pg_temp.chk('KEEP', 'the service keeps our email''s HTML as sent',
    pg_temp.keep_html(v_first, '<div dir="ltr"><p>Hi Tunde,</p><div class="gmail_signature">Kemi · Mingla</div></div>')::jsonb::text,
    '{"kept": true, "state": "kept"}');
  b := pg_temp.body(v_first);
  perform pg_temp.chk('KEEP', 'HTML, state and the words are on the body row',
    b.html_state || '|' || (b.body_html like '%gmail_signature%')::text || '|' || b.body_text || '|' || (b.html_at is not null)::text,
    E'kept|true|Hi Tunde,\n\nYour page is ready.|true');
  perform pg_temp.keep_html(v_first, '<p>Something else</p>', null, null, 'Other words');
  b := pg_temp.body(v_first);
  perform pg_temp.chk('KEEP', 'the first HTML kept is never replaced (nor the words)',
    (b.body_html like '%Hi Tunde%')::text || '|' || b.body_text, E'true|Hi Tunde,\n\nYour page is ready.');
  perform pg_temp.keep_html(v_first, null, 'gone');
  perform pg_temp.chk('KEEP', 'a later "gone" never hides HTML already kept', (pg_temp.body(v_first)).html_state, 'kept');
  perform pg_temp.lk('KEEP', 'no HTML and no reason is refused', pg_temp.keep_html(v_first, null, null), 'ERR:22023:%');
  perform pg_temp.lk('KEEP', 'an email that is not there', pg_temp.keep_html(gen_random_uuid(), '<p>x</p>'), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('KEEP', 'the column refuses HTML over 512 KB',
    pg_temp.try(format('update public.crm_email_bodies set body_html = repeat(%L, 524289) where email_id = %L', 'x', v_first)), 'ERR:23514:%');
  perform pg_temp.lk('KEEP', 'the column refuses an unknown state',
    pg_temp.try(format('update public.crm_email_bodies set html_state = %L where email_id = %L', 'maybe', v_first)), 'ERR:23514:%');
end;
$t$;

do $t$
declare v_big uuid := pg_temp.keep('big', gen_random_uuid()); v_txt uuid := pg_temp.keep('txt', gen_random_uuid()); b public.crm_email_bodies;
begin
  perform pg_temp.send('h1', v_big, '18c0ffee392', '18c0ffee392', 'Big one', 'Big words');
  -- 262,200 two-byte characters: under 512 K characters, over 512 KB.
  perform pg_temp.chk('KEEP', 'over 512 KB (bytes, not characters): too_large and no HTML',
    pg_temp.keep_html(v_big, repeat('é', 262200))::jsonb::text, '{"kept": false, "state": "too_large"}');
  perform pg_temp.chk('KEEP', 'a later HTML that fits replaces a too_large state',
    pg_temp.keep_html(v_big, '<p>Big words</p>')::jsonb->>'state', 'kept');
  perform pg_temp.send('h1', v_txt, '18c0ffee393', '18c0ffee393', 'Text one', '');
  delete from public.crm_email_bodies where email_id = v_txt;
  perform pg_temp.keep_html(v_txt, null, 'text_only',
    '[{"name":"menu.pdf","size":2048},{"name":"  "},{"name":"photo.jpg","size":"big"},"junk"]'::jsonb, 'Words from Gmail');
  b := pg_temp.body(v_txt);
  perform pg_temp.chk('KEEP', 'text_only, attachments cleaned (names kept, sizes only when whole bytes), the missing words filled',
    b.html_state || '|' || b.attachments::text || '|' || array_to_string(b.attachment_names, ',') || '|' || b.has_attachments::text || '|' || b.body_text,
    'text_only|[{"name": "menu.pdf", "size": 2048}, {"name": "photo.jpg"}]|menu.pdf,photo.jpg|true|Words from Gmail');
end;
$t$;

-- ───────────────────────────── INGEST ─────────────────────────────
do $t$
declare b public.crm_email_bodies;
begin
  perform pg_temp.chk('INGEST', 'their HTML reply is logged on the card',
    pg_temp.ingest('18c0ffee394', '18c0ffee391', jsonb_build_object('html', '<div>Thanks, here is our <b>menu</b>.</div>', 'html_state', 'kept',
      'attachments', jsonb_build_array(jsonb_build_object('name', 'menu.pdf', 'size', 1048576)), 'from_name', 'Tunde "Bello"'))::jsonb->>'logged', '1');
  perform pg_temp.keep('reply', (select id from public.crm_email_log where gmail_id = '18c0ffee394'));
  b := pg_temp.body(pg_temp.id('reply'));
  perform pg_temp.chk('INGEST', 'HTML, state, attachments with size and the plain words are kept',
    b.body_html || '|' || b.html_state || '|' || b.attachments::text || '|' || b.body_text,
    '<div>Thanks, here is our <b>menu</b>.</div>|kept|[{"name": "menu.pdf", "size": 1048576}]|Thanks, here is our menu.');
  perform pg_temp.ingest('18c0ffee395', '18c0ffee395', jsonb_build_object('html', repeat('<p>é</p>', 60000)));
  b := pg_temp.body((select id from public.crm_email_log where gmail_id = '18c0ffee395'));
  perform pg_temp.chk('INGEST', 'over 512 KB: too_large, the words stay', coalesce(b.body_html, '<none>') || '|' || b.html_state || '|' || b.body_text,
    '<none>|too_large|Thanks, here is our menu.');
  perform pg_temp.ingest('18c0ffee396', '18c0ffee396', jsonb_build_object('html_state', 'text_only'));
  perform pg_temp.chk('INGEST', 'a plain-text email: text_only',
    (pg_temp.body((select id from public.crm_email_log where gmail_id = '18c0ffee396'))).html_state, 'text_only');
  perform pg_temp.ingest('18c0ffee397', '18c0ffee397');
  perform pg_temp.chk('INGEST', 'an older caller with no html fields still logs (state not known)',
    coalesce((pg_temp.body((select id from public.crm_email_log where gmail_id = '18c0ffee397'))).html_state, '<null>'), '<null>');
end;
$t$;

-- ───────────────────────────── SOURCE ─────────────────────────────
do $t$
declare v jsonb; v_old uuid := (select id from public.crm_email_log where gmail_id = '18c0ffee397');
begin
  v := pg_temp.source('kemi', v_old)::jsonb;
  perform pg_temp.chk('SOURCE', 'a teammate gets the mailbox and Gmail id of an email with no HTML yet: fetchable',
    (v->>'mailbox') || '|' || (v->>'gmail_id') || '|' || (v->>'fetchable') || '|' || (v->>'has_html'), 'info@usemingla.com|18c0ffee397|true|false');
  v := pg_temp.source('kemi', pg_temp.id('first'))::jsonb;
  perform pg_temp.chk('SOURCE', 'kept already: nothing to fetch', (v->>'fetchable') || '|' || (v->>'state'), 'false|kept');
  perform pg_temp.chk('SOURCE', 'text_only or too_large: nothing to fetch',
    (pg_temp.source('kemi', pg_temp.id('txt'))::jsonb->>'fetchable') || '|' ||
    (pg_temp.source('kemi', (select id from public.crm_email_log where gmail_id = '18c0ffee395'))::jsonb->>'fetchable'), 'false|false');
  perform pg_temp.lk('SOURCE', 'someone outside the team is refused', pg_temp.source('nobody', v_old), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('SOURCE', 'anon is refused', pg_temp.try(format('set local role anon; select public.crm_card_email_html_source(%L::uuid)', v_old)), 'ERR:42501:%');
  reset role;
  perform pg_temp.lk('SOURCE', 'an email that is not on a card', pg_temp.source('kemi', gen_random_uuid()), 'ERR:P0002:not_found:%');
  perform pg_temp.lk('SOURCE', 'nobody reads the bodies directly', pg_temp.person('kemi', 'select count(*)::text from public.crm_email_bodies'), 'ERR:42501:%');
  perform pg_temp.chk('SOURCE', 'gone in Gmail: kept as gone, nothing more to fetch',
    pg_temp.keep_html(v_old, null, 'gone')::jsonb->>'state' || '|' || (pg_temp.source('kemi', v_old)::jsonb->>'fetchable'), 'gone|false');
end;
$t$;

-- ───────────────────────────── THREAD ─────────────────────────────
do $t$
declare v jsonb; m jsonb; v_late uuid := pg_temp.keep('late', gen_random_uuid());
begin
  perform pg_temp.send('h1', v_late, '18c0ffee398', '18c0ffee391', 'Re: Your page', 'One more thing');
  insert into public.crm_email_bodies (email_id, body_text, has_attachments, attachment_names) values (v_late, 'One more thing', true, array['old.pdf'])
    on conflict (email_id) do update set has_attachments = true, attachment_names = array['old.pdf'];
  v := pg_temp.thread('kemi', pg_temp.id('first'));
  perform pg_temp.chk('THREAD', 'the thread in order: we wrote, they replied, we wrote',
    (select string_agg(x->>'direction', ',') from jsonb_array_elements(v->'messages') x), 'outbound,inbound,outbound');
  m := v->'messages'->0;
  perform pg_temp.chk('THREAD', 'ours: the HTML as sent, kept, nothing to fetch; the words still there',
    ((m->>'html') like '%gmail_signature%')::text || '|' || (m->>'html_state') || '|' || (m->>'html_fetch') || '|' || ((m->>'body') like 'Hi Tunde%')::text,
    'true|kept|false|true');
  m := v->'messages'->1;
  perform pg_temp.chk('THREAD', 'theirs: HTML, attachments with sizes, the From name (no quotes or brackets)',
    (m->>'html_state') || '|' || (m->'files')::text || '|' || (m->>'from_name'), 'kept|[{"name": "menu.pdf", "size": 1048576}]|Tunde Bello');
  m := v->'messages'->2;
  perform pg_temp.chk('THREAD', 'logged before M39: no HTML yet, it can be fetched; files are names alone',
    coalesce(m->>'html', '<none>') || '|' || (m->>'html_fetch') || '|' || (m->'files')::text, '<none>|true|[{"name": "old.pdf"}]');
  perform pg_temp.keep_html(v_late, '<p>One more thing</p>', null, '[{"name":"old.pdf","size":10}]'::jsonb);
  m := pg_temp.thread('kemi', pg_temp.id('first'))->'messages'->2;
  perform pg_temp.chk('THREAD', 'once fetched: the HTML is read from the card, nothing more to fetch',
    (m->>'html') || '|' || (m->>'html_fetch') || '|' || (m->>'html_state') || '|' || (m->'files')::text,
    '<p>One more thing</p>|false|kept|[{"name": "old.pdf", "size": 10}]');
  perform pg_temp.lk('THREAD', 'someone outside the team cannot read it', pg_temp.person('nobody', format('select public.crm_card_email_thread(%L::uuid)::text', pg_temp.id('first'))), 'ERR:42501:forbidden:%');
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
  if v_all < 25 then raise exception '#4847 email html implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 email html implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 email html implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
