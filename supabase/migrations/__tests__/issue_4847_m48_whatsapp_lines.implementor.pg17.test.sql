-- Issue #4847 M48: two WhatsApp lines (Mingla US on Twilio, Mingla Nigeria on Meta coexistence) -- implementor suite.
-- Harness copied from issue_4847_audit_fixes. Everything rolls back. Demo brands, fake numbers (+1555..., +23480000...),
-- example.test and usemingla.com test addresses. Run from the repository root (BACKFILL reads the migration file).
--
-- MINGLA-INVARIANT: I-WHATSAPP-CHAT-IS-LINE-AND-NUMBER | issue #4847 | a WhatsApp chat is unique on (line, number); the same number can have one chat on each line
-- MINGLA-INVARIANT: I-WHATSAPP-SEND-AS-LINE | issue #4847 | whatsapp_send_check refuses a sender who may not send as the chat's line, and a line that is not connected
--
--   BACKFILL  the migration's own back-fill: a chat whose messages are all imported goes to Mingla Nigeria, others to US;
--             message sources (import, contact, admin).
--   UNIQUE    the same number on both lines; twice on one line is refused.
--   ROUTE     ingest finds the line by to_e164 and phone_number_id; an unknown line stores nothing; last_webhook_at.
--   ECHO      a message typed on the phone is an outbound 'phone' message from the line owner, once per wamid.
--   HISTORY   history rows are imported 'history' rows; a row already imported from the export is skipped; progress.
--   SEND      admin, listed sender, non-sender, the US line open while it lists nobody; line not connected; the
--             two-argument form names no sender.
--   OPEN      whatsapp_thread_open finds or makes the chat; only a sender of the line.
--   INBOX     the line filter, the line on each row, unread per line; the thread's line, can_send and "Also on".
--   ASSIGN    a chat given to another person tells them, once; a new unlinked chat on a line is the line owner's.
--   SETTINGS  whatsapp_lines_list, whatsapp_line_update (admins only, team only), the switch per line.
--
-- FAILS-ON-REVERT: without M48 there is no whatsapp_lines table (every block fails), the number is unique on its own
-- (UNIQUE) and every sender may send from every line (SEND).

\set ON_ERROR_STOP on
\set m48_backfill_threads `sed -n '/^UPDATE public.whatsapp_threads t$/,/^ WHERE t.line_id IS NULL;$/p' supabase/migrations/20290118104847_issue_4847_m48_whatsapp_lines.sql`
\set m48_backfill_source `sed -n '/^UPDATE public.whatsapp_messages$/,/^ WHERE source IS NULL;$/p' supabase/migrations/20290118104847_issue_4847_m48_whatsapp_lines.sql`
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48484800-0000-4000-c000-000000000001', 'm48-owner@usemingla.com'),
  ('kemi', '48484800-0000-4000-c000-000000000002', 'm48-growth@usemingla.com'),
  ('kunle', '48484800-0000-4000-c000-000000000003', 'm48-line@usemingla.com'),
  ('tunde', '48484800-0000-4000-c000-000000000004', 'm48-other@usemingla.com'),
  ('nobody', '48484800-0000-4000-c000-000000000005', 'm48-nobody@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m48-owner@usemingla.com', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who in ('kemi', 'kunle', 'tunde');

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;
create temp table tx_sql (k text primary key, body text not null) on commit drop;
insert into tx_sql values ('threads', :'m48_backfill_threads'), ('source', :'m48_backfill_source');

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
create function pg_temp.svc(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role service_role;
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
create function pg_temp.line(p_key text) returns uuid language sql as $fn$ select id from public.whatsapp_lines where key = p_key $fn$;
create function pg_temp.host(p_k text, p_name text, p_phone text) returns uuid
language plpgsql as $fn$
declare v_id uuid := pg_temp.keep(p_k, gen_random_uuid());
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, 'contacted', 'm48-owner@usemingla.com', 'm48-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm48-growth@usemingla.com', 'm48-owner@usemingla.com');
  if p_phone is not null then
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_id, 'phone', p_phone, public.crm_ident_key('phone', p_phone), 'm48-owner@usemingla.com');
  end if;
  return v_id;
end;
$fn$;
create function pg_temp.ingest(p jsonb) returns jsonb
language sql as $fn$ select pg_temp.svc(format('select public.whatsapp_ingest_message(%L::jsonb)::text', p))::jsonb $fn$;

-- ───────────────────────────── seed ─────────────────────────────
do $t$
begin
  insert into public.ops_settings (key, value, updated_by)
  values ('whatsapp', jsonb_build_object('provider', 'twilio', 'inbox_live', true, 'from_e164', '+15550109001',
          'prices', jsonb_build_object('NG', jsonb_build_object('marketing', 0.0516), 'US', jsonb_build_object('marketing', 0.025))), 'm48')
  on conflict (key) do update set value = public.ops_settings.value - 'disconnected_at' - 'disconnected_reason' || excluded.value;
  update public.whatsapp_lines set provider = 'twilio', e164 = '+15550109001', status = 'online', inbox_live = true where key = 'us';
  update public.whatsapp_lines set e164 = '+2348000099001', phone_number_id = '48480000000001', waba_id = '48480000000009',
         status = 'online', inbox_live = true, owner_email = 'm48-line@usemingla.com' where key = 'ng';
  delete from public.whatsapp_line_senders;
  insert into public.whatsapp_line_senders (line_id, email, added_by) values (pg_temp.line('ng'), 'm48-line@usemingla.com', 'm48');
  perform pg_temp.host('harmattan', 'Harmattan Club M48', '+2348000011111');
  perform pg_temp.host('lantern', 'Lantern Room M48', '+15550111222');
end;
$t$;

-- ───────────────────────────── BACKFILL ─────────────────────────────
do $t$
declare a uuid; b uuid; c uuid;
begin
  alter table public.whatsapp_threads alter column line_id drop not null;
  insert into public.whatsapp_threads (line_id, wa_e164) values (null, '+2348000070001') returning id into a;
  insert into public.whatsapp_threads (line_id, wa_e164) values (null, '+2348000070002') returning id into b;
  insert into public.whatsapp_threads (line_id, wa_e164) values (null, '+2348000070003') returning id into c;
  insert into public.whatsapp_messages (thread_id, import_key, direction, kind, body, imported, occurred_at)
  values (a, 'm48-bf-1', 'inbound', 'text', 'From the export', true, now() - interval '3 days'),
         (a, 'm48-bf-2', 'outbound', 'text', 'Ours in the export', true, now() - interval '3 days'),
         (b, 'm48-bf-3', 'inbound', 'text', 'From the export', true, now() - interval '3 days');
  insert into public.whatsapp_messages (thread_id, wamid, direction, kind, body, occurred_at)
  values (b, 'SMm48bf0000000000000000000000000004', 'inbound', 'text', 'Live', now() - interval '1 day');
  insert into public.whatsapp_messages (thread_id, wamid, direction, kind, body, sent_by_email, occurred_at)
  values (b, 'SMm48bf0000000000000000000000000005', 'outbound', 'text', 'Admin reply', 'm48-owner@usemingla.com', now() - interval '1 day');
  update public.whatsapp_messages set source = null where thread_id in (a, b);
  execute (select body from tx_sql where k = 'threads');
  execute (select body from tx_sql where k = 'source');
  perform pg_temp.chk('BACKFILL', 'a chat whose messages are all imported goes to Mingla Nigeria',
    (select l.key from public.whatsapp_threads t join public.whatsapp_lines l on l.id = t.line_id where t.id = a), 'ng');
  perform pg_temp.chk('BACKFILL', 'a chat with a live message stays on Mingla US',
    (select l.key from public.whatsapp_threads t join public.whatsapp_lines l on l.id = t.line_id where t.id = b), 'us');
  perform pg_temp.chk('BACKFILL', 'a chat with no messages stays on Mingla US',
    (select l.key from public.whatsapp_threads t join public.whatsapp_lines l on l.id = t.line_id where t.id = c), 'us');
  perform pg_temp.chk('BACKFILL', 'message sources: imported, inbound and outbound',
    (select string_agg(source, ',' order by body) from public.whatsapp_messages where thread_id = b), 'admin,import,contact');
  delete from public.whatsapp_threads where id in (a, b, c);
  alter table public.whatsapp_threads alter column line_id set not null;
  a := (public.whatsapp_4847_thread('+15550170009', null)).id;
  perform pg_temp.chk('BACKFILL', 'a chat made without a line is on Mingla US',
    (select l.key from public.whatsapp_threads t join public.whatsapp_lines l on l.id = t.line_id where t.id = a), 'us');
end;
$t$;

-- ───────────────────────────── UNIQUE ─────────────────────────────
do $t$
declare v text;
begin
  insert into public.whatsapp_threads (line_id, wa_e164) values (pg_temp.line('us'), '+2348000080001');
  insert into public.whatsapp_threads (line_id, wa_e164) values (pg_temp.line('ng'), '+2348000080001');
  perform pg_temp.chk('UNIQUE', 'the same number has one chat on each line',
    (select count(*)::text from public.whatsapp_threads where wa_e164 = '+2348000080001'), '2');
  begin
    insert into public.whatsapp_threads (line_id, wa_e164) values (pg_temp.line('ng'), '+2348000080001');
    v := 'OK';
  exception when unique_violation then v := 'ERR:23505';
  end;
  perform pg_temp.chk('UNIQUE', 'twice on one line is refused', v, 'ERR:23505');
end;
$t$;

-- ───────────────────────────── ROUTE ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.ingest('{"wamid":"SMm48r00000000000000000000000000001","from":"+15550111222","to_e164":"+15550109001","kind":"text","body":"Hi from Lantern"}');
  perform pg_temp.chk('ROUTE', 'Twilio''s To finds Mingla US', v->>'line_key', 'us');
  perform pg_temp.keep('us_lantern', (v->>'thread_id')::uuid);
  v := pg_temp.ingest('{"wamid":"wamid.M48.R2","from":"+15550111222","phone_number_id":"48480000000001","kind":"text","body":"Same person, the Nigerian number"}');
  perform pg_temp.chk('ROUTE', 'Meta''s phone_number_id finds Mingla Nigeria', v->>'line_key', 'ng');
  perform pg_temp.keep('ng_lantern', (v->>'thread_id')::uuid);
  perform pg_temp.chk('ROUTE', 'two chats for one number, one per line',
    (select count(distinct id)::text from public.whatsapp_threads where wa_e164 = '+15550111222'), '2');
  perform pg_temp.chk('ROUTE', 'both are on the card', (select string_agg(distinct record_id::text, ',') from public.whatsapp_threads where wa_e164 = '+15550111222'),
    pg_temp.id('lantern')::text);
  perform pg_temp.chk('ROUTE', 'the line was heard from', (select (last_webhook_at is not null)::text from public.whatsapp_lines where key = 'ng'), 'true');
  v := pg_temp.ingest('{"wamid":"wamid.M48.R3","from":"+15550111222","phone_number_id":"999999","kind":"text","body":"To a number we do not have"}');
  perform pg_temp.chk('ROUTE', 'an unknown line is refused, not filed on US', concat_ws('|', v->>'ok', v->>'reason'), 'false|unknown_line');
  perform pg_temp.chk('ROUTE', 'and nothing is stored', (select count(*)::text from public.whatsapp_messages where wamid = 'wamid.M48.R3'), '0');
  v := pg_temp.ingest('{"wamid":"SMm48r00000000000000000000000000004","from":"+15550111222","to_e164":"+15550000000","kind":"text","body":"x"}');
  perform pg_temp.chk('ROUTE', 'an unknown To too', v->>'reason', 'unknown_line');
end;
$t$;

-- ───────────────────────────── ECHO ─────────────────────────────
do $t$
declare v jsonb; m record;
begin
  v := pg_temp.ingest('{"wamid":"wamid.M48.E1","source":"phone","from":"+2348000099001","contact":"+2348000011111","phone_number_id":"48480000000001","kind":"text","body":"Yes, Saturday works.","occurred_at":"2029-01-18T10:41:00Z"}');
  perform pg_temp.keep('ng_harmattan', (v->>'thread_id')::uuid);
  select * into m from public.whatsapp_messages where wamid = 'wamid.M48.E1';
  perform pg_temp.chk('ECHO', 'a message typed on the phone is ours, from the phone, by the line owner',
    concat_ws('|', m.direction, m.source, m.sent_by_email, m.imported::text, m.status), 'outbound|phone|m48-line@usemingla.com|false|sent');
  perform pg_temp.chk('ECHO', 'it is on the contact''s chat on Mingla Nigeria',
    (select concat_ws('|', l.key, t.wa_e164) from public.whatsapp_threads t join public.whatsapp_lines l on l.id = t.line_id where t.id = m.thread_id),
    'ng|+2348000011111');
  v := pg_temp.ingest('{"wamid":"wamid.M48.E1","source":"phone","from":"+2348000099001","contact":"+2348000011111","phone_number_id":"48480000000001","kind":"text","body":"Yes, Saturday works."}');
  perform pg_temp.chk('ECHO', 'the same echo twice is stored once', concat_ws('|', v->>'duplicate', (select count(*) from public.whatsapp_messages where wamid = 'wamid.M48.E1')), 'true|1');
  perform pg_temp.chk('ECHO', 'an echo is a touch on the card',
    (select count(*)::text from public.crm_activity where record_id = pg_temp.id('harmattan') and channel = 'whatsapp' and direction = 'outbound'), '1');
end;
$t$;

-- ───────────────────────────── HISTORY ─────────────────────────────
do $t$
declare v jsonb; t uuid;
begin
  v := pg_temp.svc($q$select public.whatsapp_import_lines('+2348000033333', 'WhatsApp Chat with Lantern Room.txt', jsonb_build_array(
         jsonb_build_object('at', '2029-01-10T10:00:00Z', 'ours', false, 'author', 'Lantern Room', 'text', 'Is the venue confirmed?'),
         jsonb_build_object('at', '2029-01-10T10:03:00Z', 'ours', true, 'author', 'Mingla', 'text', 'Confirmed, see you there')), 'm48-owner@usemingla.com')::text$q$)::jsonb;
  t := (v->>'thread_id')::uuid;
  perform pg_temp.chk('HISTORY', 'an export files on the phone''s line',
    (select l.key from public.whatsapp_threads x join public.whatsapp_lines l on l.id = x.line_id where x.id = t), 'ng');
  v := pg_temp.ingest('{"wamid":"wamid.M48.H1","source":"history","direction":"inbound","from":"+2348000033333","contact":"+2348000033333","phone_number_id":"48480000000001","kind":"text","body":"Is the venue confirmed?","occurred_at":"2029-01-10T10:01:00Z"}');
  perform pg_temp.chk('HISTORY', 'a history row already imported from the export is skipped', v->>'skipped', 'already_imported');
  v := pg_temp.ingest('{"wamid":"wamid.M48.H2","source":"history","direction":"outbound","from":"+2348000099001","contact":"+2348000033333","phone_number_id":"48480000000001","kind":"text","body":"Confirmed, see you there","occurred_at":"2029-01-10T10:05:00Z"}');
  perform pg_temp.chk('HISTORY', 'ours too, within 2 minutes', v->>'skipped', 'already_imported');
  v := pg_temp.ingest('{"wamid":"wamid.M48.H3","source":"history","direction":"outbound","from":"+2348000099001","contact":"+2348000033333","phone_number_id":"48480000000001","kind":"text","body":"Confirmed, see you there","occurred_at":"2029-01-10T10:09:00Z"}');
  perform pg_temp.chk('HISTORY', 'the same words 6 minutes later are a new message', v->>'duplicate', 'false');
  perform pg_temp.chk('HISTORY', 'a history row is imported, source history, on the same chat',
    (select concat_ws('|', imported::text, source, direction, (thread_id = t)::text) from public.whatsapp_messages where wamid = 'wamid.M48.H3'),
    'true|history|outbound|true');
  v := pg_temp.ingest('{"wamid":"wamid.M48.H3","source":"history","direction":"outbound","from":"+2348000099001","contact":"+2348000033333","phone_number_id":"48480000000001","kind":"text","body":"Confirmed, see you there","occurred_at":"2029-01-10T10:09:00Z"}');
  perform pg_temp.chk('HISTORY', 'a history chunk sent twice adds nothing', v->>'duplicate', 'true');
  perform pg_temp.chk('HISTORY', 'history is not a touch and does not count as unread',
    (select unread::text from public.whatsapp_threads where id = t), '0');
  v := pg_temp.svc($q$select public.whatsapp_line_history_progress('{"phone_number_id":"48480000000001"}'::jsonb, 62)::text$q$)::jsonb;
  perform pg_temp.chk('HISTORY', 'progress: history importing at 62%', concat_ws('|', v->>'status', v->>'progress'), 'history_importing|62');
  perform pg_temp.chk('HISTORY', 'sending is allowed while history imports',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-line@usemingla.com')->>'ok'$q$, t)), 'true');
  v := pg_temp.svc($q$select public.whatsapp_line_history_progress('{"phone_number_id":"48480000000001"}'::jsonb, 100)::text$q$)::jsonb;
  perform pg_temp.chk('HISTORY', 'at 100% the line is online and the import is dated',
    concat_ws('|', v->>'status', (select (history_imported_at is not null)::text from public.whatsapp_lines where key = 'ng')), 'online|true');
end;
$t$;

-- ───────────────────────────── SEND ─────────────────────────────
do $t$
declare t uuid := pg_temp.id('ng_harmattan'); u uuid := pg_temp.id('us_lantern'); v jsonb;
begin
  v := pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-owner@usemingla.com')::text$q$, t))::jsonb;
  perform pg_temp.chk('SEND', 'an admin may send as Mingla Nigeria, and is told the route',
    concat_ws('|', v->>'ok', v->>'line_key', v->>'provider', v->>'phone_number_id', v->>'from_e164'), 'true|ng|meta|48480000000001|+2348000099001');
  perform pg_temp.chk('SEND', 'a listed sender may',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-line@usemingla.com')->>'ok'$q$, t)), 'true');
  perform pg_temp.chk('SEND', 'a teammate who is not a sender may not',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-other@usemingla.com')->>'code'$q$, t)), 'not_a_sender');
  perform pg_temp.chk('SEND', 'the refusal names the line',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-other@usemingla.com')->>'message'$q$, t)), 'Only the line''s senders can send from Mingla Nigeria.');
  perform pg_temp.chk('SEND', 'the two-argument form names no sender, so Mingla Nigeria refuses',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template')->>'code'$q$, t)), 'not_a_sender');
  v := pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-other@usemingla.com')::text$q$, u))::jsonb;
  perform pg_temp.chk('SEND', 'Mingla US lists nobody, so anyone on the team may send, from its number on Twilio',
    concat_ws('|', v->>'ok', v->>'provider', v->>'from_e164'), 'true|twilio|+15550109001');
  insert into public.whatsapp_line_senders (line_id, email) values (pg_temp.line('us'), 'm48-growth@usemingla.com');
  perform pg_temp.chk('SEND', 'once Mingla US lists senders, others may not',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-other@usemingla.com')->>'code'$q$, u)), 'not_a_sender');
  delete from public.whatsapp_line_senders where line_id = pg_temp.line('us');
  update public.whatsapp_lines set status = 'not_connected' where key = 'ng';
  v := pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-owner@usemingla.com')::text$q$, t))::jsonb;
  perform pg_temp.chk('SEND', 'a line that is not connected refuses', concat_ws('|', v->>'code', v->>'message'), 'line_not_connected|Mingla Nigeria isn''t connected yet.');
  update public.whatsapp_lines set status = 'online', inbox_live = false where key = 'ng';
  perform pg_temp.chk('SEND', 'a line switched off refuses',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template', 'm48-owner@usemingla.com')->>'code'$q$, t)), 'not_live');
  update public.whatsapp_lines set inbox_live = true where key = 'ng';
  perform pg_temp.svc($q$select public.whatsapp_set_connection(false, 'Meta refused the token.', 'ng')::text$q$);
  perform pg_temp.chk('SEND', 'a Meta refusal on one line disconnects that line only',
    (select string_agg(key || '=' || status, ',' order by key) from public.whatsapp_lines), 'ng=disconnected,us=online');
  perform pg_temp.svc($q$select public.whatsapp_set_connection(true, null, 'ng')::text$q$);
  perform pg_temp.lk('SEND', 'a signed-in person cannot call the send check', pg_temp.person('kemi', format('select public.whatsapp_send_check(%L, ''text'', ''x'')::text', t)), 'ERR:42501%');
end;
$t$;

-- ───────────────────────────── OPEN ─────────────────────────────
do $t$
declare v jsonb; v2 jsonb;
begin
  v := pg_temp.person('kunle', $q$select public.whatsapp_thread_open('ng', '+234 800 004 4444', null)::text$q$)::jsonb;
  perform pg_temp.chk('OPEN', 'a sender opens a new chat on the line', concat_ws('|', v->>'line_key', v->>'created'), 'ng|true');
  v2 := pg_temp.person('kunle', $q$select public.whatsapp_thread_open('ng', '+2348000044444', null)::text$q$)::jsonb;
  perform pg_temp.chk('OPEN', 'opening it again finds the same chat', concat_ws('|', (v2->>'thread_id' = v->>'thread_id')::text, v2->>'created'), 'true|false');
  perform pg_temp.chk('OPEN', 'the new chat is the opener''s', (select assignee_email from public.whatsapp_threads where id = (v->>'thread_id')::uuid), 'm48-line@usemingla.com');
  perform pg_temp.lk('OPEN', 'someone who is not a sender cannot open a chat on Mingla Nigeria',
    pg_temp.person('tunde', $q$select public.whatsapp_thread_open('ng', '+2348000044445', null)::text$q$), 'ERR:42501:not_a_sender%');
  perform pg_temp.lk('OPEN', 'a number without a country code is refused',
    pg_temp.person('kunle', $q$select public.whatsapp_thread_open('ng', '0803', null)::text$q$), 'ERR:22023:invalid_number%');
  v := pg_temp.person('tunde', format($q$select public.whatsapp_thread_open('us', '+2348000011111', %L)::text$q$, pg_temp.id('harmattan')))::jsonb;
  perform pg_temp.chk('OPEN', 'on Mingla US anyone opens it, linked to the card',
    concat_ws('|', v->>'line_key', v->>'created', v->>'record_id'), 'us|true|' || pg_temp.id('harmattan'));
  perform pg_temp.lk('OPEN', 'outside the team is refused', pg_temp.person('nobody', $q$select public.whatsapp_thread_open('us', '+15550170001', null)::text$q$), 'ERR:42501%');
end;
$t$;

-- ───────────────────────────── INBOX ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('kemi', $q$select public.whatsapp_inbox('everyone', 'all', null, 'ng')::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'the NG filter lists only Mingla Nigeria chats',
    (select string_agg(distinct x->>'line_key', ',') from jsonb_array_elements(v->'items') x), 'ng');
  perform pg_temp.chk('INBOX', 'each row names its line',
    (select concat_ws('|', x->>'line_label', x->>'line_short') from jsonb_array_elements(v->'items') x limit 1), 'Mingla Nigeria|NG');
  perform pg_temp.chk('INBOX', 'unread chats per line',
    (select string_agg(concat_ws('=', x->>'key', x->>'unread'), ',') from jsonb_array_elements(v->'lines') x),
    (select string_agg(concat_ws('=', l.key, (select count(*) from public.whatsapp_threads t where t.line_id = l.id and t.unread > 0)), ',' order by l.key = 'us' desc, l.key)
       from public.whatsapp_lines l));
  v := pg_temp.person('kemi', $q$select public.whatsapp_inbox('everyone', 'all', 'Lantern Room M48')::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'no filter: both lines (Lantern Room twice)',
    (select string_agg(x->>'line_key', ',' order by x->>'line_key') from jsonb_array_elements(v->'items') x where x->>'number' = '+15550111222'), 'ng,us');
  perform pg_temp.lk('INBOX', 'an unknown line filter is refused',
    pg_temp.person('kemi', $q$select public.whatsapp_inbox('everyone', 'all', null, 'zz')::text$q$), 'ERR:22023:invalid_filter%');
  v := pg_temp.person('tunde', format('select public.whatsapp_thread(%L)::text', pg_temp.id('ng_lantern')))::jsonb;
  perform pg_temp.chk('INBOX', 'the thread names its line and says the reader may not send',
    concat_ws('|', v->'line'->>'label', v->'thread'->>'can_send', v->'thread'->>'provider'), 'Mingla Nigeria|false|meta');
  perform pg_temp.chk('INBOX', '"Also on": the same number''s chat on the other line',
    (select concat_ws('|', x->>'key', x->>'thread_id', x->>'messages') from jsonb_array_elements(v->'other_lines') x),
    'us|' || pg_temp.id('us_lantern') || '|1');
  v := pg_temp.person('kemi', format('select public.whatsapp_thread(%L)::text', pg_temp.id('ng_harmattan')))::jsonb;
  perform pg_temp.chk('INBOX', 'each message carries its source and who sent it',
    (select concat_ws('|', x->>'source', x->>'sent_by') from jsonb_array_elements(v->'messages') x where x->>'body' = 'Yes, Saturday works.'),
    'phone|' || public.ops_name('m48-line@usemingla.com'));
  v := pg_temp.person('kemi', 'select public.whatsapp_unread_count()::text')::jsonb;
  perform pg_temp.chk('INBOX', 'the badge counts per line', (v->'lines' ? 'ng' and v->'lines' ? 'us')::text, 'true');
end;
$t$;

-- ───────────────────────────── ASSIGN ─────────────────────────────
do $t$
declare v jsonb; k uuid; t uuid := pg_temp.id('ng_lantern');
begin
  select id into k from tx_people where who = 'tunde';
  perform pg_temp.chk('ASSIGN', 'the chat starts with the card owner', (select assignee_email from public.whatsapp_threads where id = t), 'm48-growth@usemingla.com');
  perform pg_temp.person('seth', format($q$select public.whatsapp_thread_assign(%L, 'm48-other@usemingla.com')::text$q$, t));
  perform pg_temp.chk('ASSIGN', 'the new owner is told, with a link to the chat',
    (select count(*)::text from public.team_mentions m where m.target_user_id = k and m.deep_link like '%thread=' || t::text), '1');
  perform pg_temp.chk('ASSIGN', 'the alert goes out',
    (select count(*)::text from public.notification_outbox o where o.user_id = k and o.payload->>'deep_link' like '%thread=' || t::text), '1');
  perform pg_temp.person('seth', format($q$select public.whatsapp_thread_assign(%L, 'm48-other@usemingla.com')::text$q$, t));
  perform pg_temp.chk('ASSIGN', 'giving it to the same person again tells nobody',
    (select count(*)::text from public.team_mentions m where m.target_user_id = k and m.deep_link like '%thread=' || t::text), '1');
  perform pg_temp.person('tunde', format($q$select public.whatsapp_thread_assign(%L, 'm48-owner@usemingla.com')::text$q$, t));
  perform pg_temp.person('tunde', format($q$select public.whatsapp_thread_assign(%L, 'm48-other@usemingla.com')::text$q$, t));
  perform pg_temp.chk('ASSIGN', 'taking a chat yourself tells nobody',
    (select count(*)::text from public.team_mentions m where m.target_user_id = k and m.deep_link like '%thread=' || t::text), '1');
  v := pg_temp.ingest('{"wamid":"wamid.M48.A1","from":"+2348000055555","phone_number_id":"48480000000001","kind":"text","body":"Hello, I saw your post"}');
  perform pg_temp.chk('ASSIGN', 'a new chat on no card on Mingla Nigeria is the line owner''s',
    (select assignee_email from public.whatsapp_threads where id = (v->>'thread_id')::uuid), 'm48-line@usemingla.com');
  perform pg_temp.chk('ASSIGN', 'and the line owner hears about it',
    (select count(*)::text from public.team_mentions m join tx_people p on p.id = m.target_user_id
      where p.who = 'kunle' and m.deep_link like '%thread=' || (v->>'thread_id')), '1');
end;
$t$;

-- ───────────────────────────── SETTINGS ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('kemi', 'select public.whatsapp_lines_list()::text')::jsonb;
  perform pg_temp.chk('SETTINGS', 'both lines, US first, with their state',
    (select string_agg(concat_ws(':', x->>'key', x->>'status', x->>'provider'), ',') from jsonb_array_elements(v->'items') x), 'us:online:twilio,ng:online:meta');
  perform pg_temp.chk('SETTINGS', 'the NG line lists its owner and senders; US is open to everyone',
    (select concat_ws('|', x->>'owner_email', x->'senders'->0->>'email', (select y->>'open_to_everyone' from jsonb_array_elements(v->'items') y where y->>'key' = 'us'))
       from jsonb_array_elements(v->'items') x where x->>'key' = 'ng'), 'm48-line@usemingla.com|m48-line@usemingla.com|true');
  perform pg_temp.chk('SETTINGS', 'a growth teammate is not an admin here', v->>'is_admin', 'false');
  perform pg_temp.lk('SETTINGS', 'a growth teammate cannot change a line',
    pg_temp.person('kemi', $q$select public.whatsapp_line_update('ng', '{"label":"Kunle''s line"}'::jsonb)::text$q$), 'ERR:42501%');
  v := pg_temp.person('seth', $q$select public.whatsapp_line_update('ng', '{"label":"Mingla Nigeria","senders":["m48-line@usemingla.com","M48-Growth@usemingla.com "]}'::jsonb)::text$q$)::jsonb;
  perform pg_temp.chk('SETTINGS', 'an admin sets the senders', v->>'senders', '["m48-growth@usemingla.com", "m48-line@usemingla.com"]');
  perform pg_temp.lk('SETTINGS', 'a sender must be on the team',
    pg_temp.person('seth', $q$select public.whatsapp_line_update('ng', '{"senders":["m48-nobody@example.test"]}'::jsonb)::text$q$), 'ERR:22023:invalid_person%');
  perform pg_temp.lk('SETTINGS', 'an owner must be on the team',
    pg_temp.person('seth', $q$select public.whatsapp_line_update('ng', '{"owner_email":"m48-nobody@example.test"}'::jsonb)::text$q$), 'ERR:22023:invalid_person%');
  perform pg_temp.chk('SETTINGS', 'the change is logged',
    (select count(*)::text from public.ops_agent_log l where l.action = 'setting_changed' and l.detail->>'key' = 'whatsapp_line'), '1');
  perform pg_temp.chk('SETTINGS', 'an admin switches Mingla Nigeria off',
    pg_temp.person('seth', $q$select public.whatsapp_inbox_live_set(false, 'test', 'ng')->>'line_key'$q$), 'ng');
  perform pg_temp.chk('SETTINGS', 'that leaves Mingla US and the old setting alone',
    concat_ws('|', (select string_agg(key || '=' || inbox_live, ',' order by key) from public.whatsapp_lines),
      (select value->>'inbox_live' from public.ops_settings where key = 'whatsapp')), 'ng=false,us=true|true');
  perform pg_temp.chk('SETTINGS', 'the default line is Mingla US',
    pg_temp.person('seth', $q$select public.whatsapp_inbox_live_set(false)->>'line_key'$q$), 'us');
  perform pg_temp.chk('SETTINGS', 'which keeps the old setting in step',
    concat_ws('|', (select inbox_live::text from public.whatsapp_lines where key = 'us'),
      (select value->>'inbox_live' from public.ops_settings where key = 'whatsapp')), 'false|false');
  perform pg_temp.chk('SETTINGS', 'nobody signed in can read the line tables',
    (has_table_privilege('authenticated', 'public.whatsapp_lines', 'select') or has_table_privilege('anon', 'public.whatsapp_line_senders', 'select'))::text, 'false');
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
  if v_all < 60 then raise exception '#4847 M48 WhatsApp lines recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M48 WhatsApp lines: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M48 WhatsApp lines: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
