-- Issue #4847 M47: fixes from the outreach CRM audit -- implementor suite. Harness copied from
-- issue_4847_one_email_thread (same helpers). Everything rolls back. Demo brands, fake numbers (+1555...), example.test.
--
-- MINGLA-INVARIANT: I-EMAIL-THREAD-KEY-BOUNDED | issue #4847 | an email thread key on a card is the card and an md5 of the subject (at most 74 characters), so a Gmail thread and the connector's copies are one thread
-- MINGLA-INVARIANT: I-WHATSAPP-UNLINKED-ALERTS | issue #4847 | a WhatsApp message from a number on no card tells the owners and admins once per unanswered stretch
--
--   KEY    bounded keys; a Gmail email and a connector copy with the same subject on a card are one thread.
--   INBOX  admin_email_inbox honours its row limit, counts a thread once, shows the main owner, carries email_id.
--   LINK   crm_email_link puts an email on no card onto a card, once.
--   REPLY  reply_to is the last address that wrote to us in the thread, else the card's email.
--   WA     unlinked alert (once a stretch), badge count, provider, Twilio templates (Content SID only, own-country
--          price), template language on a message, paused words on Twilio, phone search, link keeps the number,
--          the inbox switch (owners and admins only), quote lines skipped on import.
--   BOARD  the preview line skips the data move's note; Review confirms only cards whose stage stays; Library sorts by
--          last activity.
--
-- FAILS-ON-REVERT: without M47 the Gmail email is its own thread (KEY), the limit is ignored (INBOX) and the
-- unlinked message tells nobody (WA).

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474700-0000-4000-c000-000000000001', 'm47-owner@usemingla.com'),
  ('kemi', '48474700-0000-4000-c000-000000000003', 'm47-growth@usemingla.com'),
  ('nobody', '48474700-0000-4000-c000-000000000005', 'm47-nobody@example.test');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('m47-owner@usemingla.com', 'owner', 'active', now());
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
  values (v_id, 'hosts', p_name, 'contacted', 'm47-owner@usemingla.com', 'm47-owner@usemingla.com');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'm47-growth@usemingla.com', 'm47-owner@usemingla.com');
  return v_id;
end;
$fn$;
create function pg_temp.mail(p_k text, p_record uuid, p_dir text, p_subject text, p_hours int, p_thread text default null) returns uuid
language plpgsql as $fn$
declare v_id uuid := pg_temp.keep(p_k, gen_random_uuid());
begin
  insert into public.crm_email_log (id, record_id, message_id, matched_address, direction, mailbox, from_address, subject, snippet,
                                    sent_at, stage_at, logged_by, source, thread_id)
  values (v_id, p_record, 'm47-' || p_k || '@example.test', 'host-m47@example.test', p_dir, 'info@usemingla.com',
          CASE WHEN p_dir = 'inbound' THEN 'host-m47@example.test' ELSE 'info@usemingla.com' END,
          p_subject, 'words ' || p_k, now() - make_interval(hours => p_hours), 'contacted', 'm47-owner@usemingla.com', 'connector', p_thread);
  return v_id;
end;
$fn$;


-- ───────────────────────────── seed ─────────────────────────────
do $t$
declare h uuid; h2 uuid;
begin
  -- the WhatsApp settings as production has them (Twilio, live), with prices
  insert into public.ops_settings (key, value, updated_by)
  values ('whatsapp', jsonb_build_object('provider', 'twilio', 'inbox_live', true, 'from_e164', '+15550100',
          'prices', jsonb_build_object('NG', jsonb_build_object('marketing', 0.0516), 'US', jsonb_build_object('marketing', 0.025))), 'm47')
  on conflict (key) do update set value = public.ops_settings.value - 'disconnected_at' - 'disconnected_reason' || excluded.value;
  -- [TEST-MOD #4847 M48] the US line's row is the truth for the US line (Twilio, on, online).
  update public.whatsapp_lines set provider = 'twilio', inbox_live = true, status = 'online' where key = 'us';
  h := pg_temp.host('drive', 'Harmattan Club M47');
  h2 := pg_temp.host('lantern', 'Lantern Room M47');
  perform pg_temp.mail('c1', h, 'outbound', 'Friday plans', 50);
  perform pg_temp.mail('c2', h, 'inbound', 'Re: Friday plans', 40, 'gt-m47');
  perform pg_temp.mail('c3', h, 'outbound', 'Only ours M47', 30);
  perform pg_temp.mail('long', h, 'outbound', repeat('Harmattan Club long subject ', 15), 25);
  perform pg_temp.mail('u1', null, 'inbound', 'Hello M47', 3, 'gt-unlinked-m47');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (h, 'email', 'card-m47@example.test', public.crm_ident_key('email', 'card-m47@example.test'), 'm47-owner@usemingla.com');
  -- a second owner who is the main one
  insert into public.crm_record_owners (record_id, owner_email, added_by, is_main)
  values (h, 'm47-owner@usemingla.com', 'm47-owner@usemingla.com', true);
end;
$t$;

-- ───────────────────────────── KEY ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('KEY', 'a Gmail email and the connector copy with the same subject are one thread',
    (select count(distinct public.crm_4847_thread_key(e))::text from public.crm_email_log e where e.id in (pg_temp.id('c1'), pg_temp.id('c2'))), '1');
  perform pg_temp.chk('KEY', 'a long subject keeps the key bounded',
    (select (char_length(public.crm_4847_thread_key(e)) <= 74)::text from public.crm_email_log e where e.id = pg_temp.id('long')), 'true');
  perform pg_temp.chk('KEY', 'off a card, Gmail''s thread id', (select public.crm_4847_thread_key(e) from public.crm_email_log e where e.id = pg_temp.id('u1')), 'gt-unlinked-m47');
  -- two separate Gmail conversations with the same subject on one card stay apart
  perform pg_temp.mail('s1', pg_temp.id('lantern'), 'outbound', 'Same words M47', 12, 'gt-same-a');
  perform pg_temp.mail('s2', pg_temp.id('lantern'), 'inbound', 'Re: Same words M47', 11, 'gt-same-b');
  perform pg_temp.chk('KEY', 'two Gmail conversations with one subject on a card stay two threads',
    (select count(distinct public.crm_4847_thread_key(e))::text from public.crm_email_log e where e.id in (pg_temp.id('s1'), pg_temp.id('s2'))), '2');
end;
$t$;

-- ───────────────────────────── INBOX ─────────────────────────────
do $t$
declare v jsonb; r jsonb;
begin
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'all', 'M47', 1)::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'the row limit holds', jsonb_array_length(v->'items')::text, '1');
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'all', 'Friday', 100)::text$q$)::jsonb;
  select x into r from jsonb_array_elements(v->'items') x where x->>'record_id' = pg_temp.id('drive')::text;
  perform pg_temp.chk('INBOX', 'one row for the thread, both emails counted, the newest opens it',
    concat_ws('|', r->>'count', r->>'open_id'), '2|' || pg_temp.id('c2'));
  perform pg_temp.chk('INBOX', 'the main owner is shown', r->>'owner', public.ops_name('m47-owner@usemingla.com'));
  v := pg_temp.person('kemi', $q$select public.admin_email_inbox('everyone', 'unlinked', 'Hello M47', 100)::text$q$)::jsonb;
  perform pg_temp.chk('INBOX', 'an email on no card carries email_id (and no open_id)',
    (select concat_ws('|', x->>'email_id', coalesce(x->>'open_id', '-')) from jsonb_array_elements(v->'items') x limit 1), pg_temp.id('u1') || '|-');
end;
$t$;

-- ───────────────────────────── REPLY ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('kemi', format('select public.crm_card_email_thread(%L)::text', pg_temp.id('c1')))::jsonb;
  perform pg_temp.chk('REPLY', 'a reply goes to whoever last wrote to us in the thread', v->>'reply_to', 'host-m47@example.test');
  v := pg_temp.person('kemi', format('select public.crm_card_email_thread(%L)::text', pg_temp.id('c3')))::jsonb;
  perform pg_temp.chk('REPLY', 'a thread nobody answered replies to the card''s email', v->>'reply_to', 'card-m47@example.test');
  v := pg_temp.person('kemi', format('select public.crm_card_email_reply_target(%L, %L)::text', pg_temp.id('drive'), pg_temp.id('c1')))::jsonb;
  perform pg_temp.chk('REPLY', 'the send path is told the same address', v->>'reply_to', 'host-m47@example.test');
end;
$t$;

-- ───────────────────────────── LINK ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('LINK', 'an email on no card goes onto the card',
    (pg_temp.person('kemi', format('select public.crm_email_link(%L, %L)::text', pg_temp.id('u1'), pg_temp.id('lantern')))::jsonb)->>'linked', '1');
  perform pg_temp.chk('LINK', 'it is on the card now',
    (select record_id::text from public.crm_email_log where id = pg_temp.id('u1')), pg_temp.id('lantern')::text);
  perform pg_temp.lk('LINK', 'linking it again is refused',
    pg_temp.person('kemi', format('select public.crm_email_link(%L, %L)::text', pg_temp.id('u1'), pg_temp.id('drive'))), 'ERR:22023:already_linked%');
  perform pg_temp.lk('LINK', 'someone outside the team is refused',
    pg_temp.person('nobody', format('select public.crm_email_link(%L, %L)::text', pg_temp.id('c1'), pg_temp.id('drive'))), 'ERR:%');
end;
$t$;

-- ───────────────────────────── WA ─────────────────────────────
do $t$
declare v jsonb; v_thread uuid; v_owner uuid; v_sid text := 'HX' || repeat('a1', 16); v_other uuid; v_card uuid;
begin
  select id into v_owner from tx_people where who = 'seth';
  v := pg_temp.svc($q$select public.whatsapp_ingest_message('{"wamid":"SMm47000000000000000000000000000001","from":"+15550100","name":"Lantern Room M47","kind":"text","body":"Hello from M47"}'::jsonb)::text$q$)::jsonb;
  v_thread := (v->>'thread_id')::uuid;
  perform pg_temp.keep('wa', v_thread);
  perform pg_temp.chk('WA', 'a number on no card stays unlinked', coalesce(v->>'record_id', '-'), '-');
  perform pg_temp.chk('WA', 'the owners and admins are told',
    (select count(*)::text from public.team_mentions m where m.target_user_id = v_owner and m.deep_link like '%tab=whatsapp%'), '1');
  perform pg_temp.svc($q$select public.whatsapp_ingest_message('{"wamid":"SMm47000000000000000000000000000002","from":"+15550100","kind":"text","body":"Still there?"}'::jsonb)::text$q$);
  perform pg_temp.chk('WA', 'once per unanswered stretch',
    (select count(*)::text from public.team_mentions m where m.target_user_id = v_owner and m.deep_link like '%tab=whatsapp%'), '1');
  v := pg_temp.person('kemi', 'select public.whatsapp_unread_count()::text')::jsonb;
  perform pg_temp.chk('WA', 'the badge counts the unread chat', ((v->>'threads')::int >= 1 and (v->>'unlinked')::int >= 1)::text, 'true');
  v := pg_temp.person('kemi', $q$select public.whatsapp_inbox('everyone', 'unlinked', 'M47')::text$q$)::jsonb;
  perform pg_temp.chk('WA', 'the inbox names the provider and lists the chat in Needs linking',
    concat_ws('|', v->>'provider', jsonb_array_length(v->'items')), 'twilio|1');

  -- templates on Twilio
  insert into public.whatsapp_templates (name, language, category, status, twilio_content_sid) values ('m47_hello', 'en_US', 'marketing', 'approved', v_sid);
  insert into public.whatsapp_templates (name, language, category, status) values ('m47_plain', 'en', 'marketing', 'approved');
  v := pg_temp.person('kemi', format('select public.whatsapp_templates_list(%L)::text', v_thread))::jsonb;
  perform pg_temp.chk('WA', 'on Twilio only templates with a Content SID, priced for the US',
    (select string_agg(concat_ws('|', x->>'name', x->>'content_sid', x->>'price_usd'), ',') from jsonb_array_elements(v->'items') x where x->>'name' like 'm47%'),
    'm47_hello|' || v_sid || '|0.025');
  v_other := (pg_temp.svc($q$select public.whatsapp_ingest_message('{"wamid":"SMm47000000000000000000000000000003","from":"+447700900123","kind":"text","body":"Hi"}'::jsonb)::text$q$)::jsonb->>'thread_id')::uuid;
  v := pg_temp.person('kemi', format('select public.whatsapp_templates_list(%L)::text', v_other))::jsonb;
  perform pg_temp.chk('WA', 'no Nigerian price for a UK number',
    (select coalesce(x->>'price_usd', '-') from jsonb_array_elements(v->'items') x where x->>'name' = 'm47_hello'), '-');
  perform pg_temp.svc(format($q$select public.whatsapp_record_outbound(%L, 'template', null, %L, 'SMm47000000000000000000000000000009', 'm47-owner@usemingla.com', 'failed', 'x')::text$q$, v_thread, v_sid));
  v := pg_temp.person('kemi', format('select public.whatsapp_thread(%L)::text', v_thread))::jsonb;
  perform pg_temp.chk('WA', 'a template message carries its language and name (Retry)',
    (select concat_ws('|', x->>'template_language', x->>'template_label') from jsonb_array_elements(v->'messages') x where x->>'template' = v_sid), 'en_US|m47_hello');

  -- paused words on Twilio
  update public.ops_settings set value = value || '{"disconnected_at":"2029-01-16T00:00:00Z"}'::jsonb where key = 'whatsapp';
  perform pg_temp.chk('WA', 'paused on Twilio names no Meta token',
    pg_temp.svc(format($q$select public.whatsapp_send_check(%L, 'template')->>'message'$q$, v_thread)), 'WhatsApp sending is paused: Twilio refused the send.');
  update public.ops_settings set value = value - 'disconnected_at' where key = 'whatsapp';

  -- phone search and linking
  v_card := pg_temp.host('phone', 'Lantern Room Phone M47');
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_card, 'phone', '+15550199', public.crm_ident_key('phone', '+15550199'), 'm47-owner@usemingla.com');
  v := pg_temp.person('kemi', $q$select public.crm_card_phone_search('(555) 0199')::text$q$)::jsonb;
  perform pg_temp.chk('WA', 'a card is found by its phone digits',
    (select string_agg(x->>'id', ',') from jsonb_array_elements(v->'items') x), v_card::text);
  perform pg_temp.chk('WA', 'too few digits finds nothing',
    jsonb_array_length((pg_temp.person('kemi', $q$select public.crm_card_phone_search('0199')::text$q$)::jsonb)->'items')::text, '0');
  v := pg_temp.person('kemi', format('select public.whatsapp_thread_link(%L, %L)::text', v_thread, pg_temp.id('lantern')))::jsonb;
  perform pg_temp.chk('WA', 'linking keeps the number on the card', v->>'phone_added', 'true');
  perform pg_temp.chk('WA', 'the number is a phone identifier of the card',
    (select count(*)::text from public.crm_record_identifiers i where i.record_id = pg_temp.id('lantern') and i.kind = 'phone'
        and i.value_key = public.crm_ident_key('phone', '+15550100')), '1');

  -- the inbox switch
  perform pg_temp.lk('WA', 'a growth teammate cannot switch the inbox', pg_temp.person('kemi', 'select public.whatsapp_inbox_live_set(false)::text'), 'ERR:42501:%');
  perform pg_temp.chk('WA', 'the owner switches it off',
    (pg_temp.person('seth', 'select public.whatsapp_inbox_live_set(false)::text')::jsonb)->>'inbox_live', 'false');
  perform pg_temp.chk('WA', 'the setting is off', (select value->>'inbox_live' from public.ops_settings where key = 'whatsapp'), 'false');
  perform pg_temp.chk('WA', 'the switch is logged',
    (select count(*)::text from public.ops_agent_log l where l.action = 'setting_changed' and l.detail->>'field' = 'inbox_live'), '1');

  -- quote lines on import
  v := pg_temp.svc($q$select public.whatsapp_import_lines('+15550111', 'm47.txt', jsonb_build_array(
         jsonb_build_object('at', '2029-01-10T10:00:00Z', 'ours', true, 'author', 'Mingla', 'text', 'Harmattan Club, here is the plan for Friday night at the venue'),
         jsonb_build_object('at', '2029-01-10T10:05:00Z', 'ours', false, 'author', 'Them', 'text', 'Harmattan Club, here is the plan for Friday night at the venue - great'),
         jsonb_build_object('at', '2029-01-10T10:06:00Z', 'ours', false, 'author', 'Them', 'text', 'See you then')), 'm47-owner@usemingla.com')::text$q$)::jsonb;
  perform pg_temp.chk('WA', 'a quote of our line is skipped, their own line is kept', concat_ws('|', v->>'added', v->>'quotes_skipped'), '2|1');
end;
$t$;

-- ───────────────────────────── BOARD ─────────────────────────────
do $t$
declare v jsonb; h uuid; v_sug text; v_stage text; r jsonb;
begin
  h := pg_temp.host('board', 'Harmattan Club Board M47');
  insert into public.crm_activity (record_id, kind, actor_email, via, body, occurred_at)
  values (h, 'note', 'm47-owner@usemingla.com', null, 'Real note M47', now() - interval '2 hours'),
         (h, 'note', 'system@usemingla.com', 'data_move', 'Name put back to Harmattan Club Board M47.', now() - interval '1 hour');
  v := pg_temp.person('kemi', $q$select public.crm_board_list('hosts')::text$q$)::jsonb;
  perform pg_temp.chk('BOARD', 'the preview line skips the data move''s note',
    (select x->'last'->>'body' from jsonb_array_elements(v->'records') x where x->>'id' = h::text), 'Real note M47');
  perform pg_temp.chk('BOARD', 'the note is still in History',
    (select count(*)::text from public.crm_activity a where a.record_id = h and a.via = 'data_move'), '1');

  v := pg_temp.person('kemi', $q$select public.host_library_list(null, '{}'::jsonb, 'last_activity', 0, 120)::text$q$)::jsonb;
  perform pg_temp.chk('BOARD', 'Library carries last activity',
    (select (x->>'last_activity_at' is not null)::text from jsonb_array_elements(v->'folders') x where x->>'record_id' = h::text), 'true');

  -- Review: a card in Needs review; confirmed only when its suggestion is its own stage
  perform public.crm_4847_home_sync(true);
  update public.crm_record_pipelines set review_state = 'needs_review', legacy_stage = stage, review_batch = 1 where record_id = h;
  perform public.crm_4847_home_sync(false);
  v_sug := public.crm_4847_review_suggest(h, 'hosts')->>'stage';
  select stage into v_stage from public.crm_record_pipelines where record_id = h and pipeline = 'hosts';
  perform pg_temp.lk('BOARD', 'a reason is required', pg_temp.person('kemi', 'select public.crm_review_confirm_unchanged(null)::text'), 'ERR:22023:reason_required%');
  perform pg_temp.lk('BOARD', 'an agent cannot confirm', pg_temp.agent('kemi', $q$select public.crm_review_confirm_unchanged('m47')::text$q$), 'ERR:42501:needs_a_person%');
  r := pg_temp.person('kemi', $q$select public.crm_review_confirm_unchanged('Stage stays the same (M47)')::text$q$)::jsonb;
  perform pg_temp.chk('BOARD', 'it returns a count', (r ? 'confirmed')::text, 'true');
  perform pg_temp.chk('BOARD', 'the card is confirmed only when its stage would not change',
    (select concat_ws('|', review_state, stage) from public.crm_record_pipelines where record_id = h and pipeline = 'hosts'),
    concat_ws('|', CASE WHEN v_sug = v_stage THEN 'reviewed' ELSE 'needs_review' END, v_stage));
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
  if v_all < 35 then raise exception '#4847 M47 audit fixes recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 M47 audit fixes: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 M47 audit fixes: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
