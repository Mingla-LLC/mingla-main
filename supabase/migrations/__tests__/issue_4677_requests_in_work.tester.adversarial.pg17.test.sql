-- MINGLA-INVARIANT: I-4677-APP-ERROR-FLOOD-BOUNDED | issue #4677 | one account can add at most 5 new app errors (screen, code or request card) a day, an Explorer-only account none, many codes on one screen open at most one request, and a refused report writes nothing (A-FLOOD here).
--
-- Issue #4677 -- tester adversarial suite (L3 tester gate, 1 Dec 2026),
-- adjusted in the rework for: report_app_error acting only for Host brand
-- members and teammates, the 5-new-errors-a-day cap, titles from the server
-- map, request owners from ops_request_settings.owner_emails (Seth and
-- Taofeek), and unowned rows in the Support panel. Runs on the fully
-- replayed PG17 schema as supabase_admin; everything is rolled back.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('kun',  '46770000-0000-4000-a000-000000000001', 'kunle.t4677@test.local'),
  ('tao',  '46770000-0000-4000-a000-000000000002', 'taofeek.t4677@test.local'),
  ('ray',  '46770000-0000-4000-a000-000000000003', 'ray.t4677@test.local'),
  ('cus',  '46770000-0000-4000-a000-000000000004', 'cus.t4677@test.local'),
  ('cus2', '46770000-0000-4000-a000-000000000005', 'cus2.t4677@test.local'),
  ('sth',  '46770000-0000-4000-a000-000000000007', 'seth.t4677@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
-- kun: admin (Support staff through admin_users). tao: growth + Support
-- staff. ray: growth (Work board, not Support). cus, cus2: hosts.
insert into public.admin_users (email, role, status, accepted_at) values ('seth.t4677@test.local', 'admin', 'active', now()), ('kunle.t4677@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('taofeek.t4677@test.local', 'growth', 'active', now()), ('ray.t4677@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role) values ('46770000-0000-4000-a000-000000000002', true, true, 'staff');
update public.ops_request_settings set owner_emails = array['seth.t4677@test.local', 'taofeek.t4677@test.local'] where id;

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
language plpgsql as $fn$ begin perform pg_temp.next_request(); return pg_temp.as_(p_who, p_sql); end; $fn$;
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
create function pg_temp.uid(p_who text) returns uuid language sql as $fn$ select id from tx_people where who = p_who $fn$;
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;
create function pg_temp.ppl(p_card uuid, p_role text) returns text
language sql as $fn$ select string_agg(e, ',' order by e) from unnest(public.ops_card_people(p_card, p_role)) e $fn$;
create function pg_temp.agent(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text;
begin
  perform pg_temp.next_request();
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  insert into public.team_agent_calls (key_id, owner_email, actor_uid, agent, tool, xact_id, started_at)
  values (gen_random_uuid(), v_email, v_id, 'claude', 'add_work', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
create function pg_temp.report(p_who text, p_payload jsonb) returns jsonb
language plpgsql as $fn$ begin return pg_temp.as_(p_who, format('select public.report_app_error(%L::jsonb)::text', p_payload))::jsonb; end; $fn$;

-- A brand cus belongs to and cus2 does not (cus2 has its own).
insert into public.creator_accounts (id) values ('46770000-0000-4000-a000-000000000004'), ('46770000-0000-4000-a000-000000000005') on conflict (id) do nothing;
do $s$
declare b uuid;
begin
  insert into public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency, contact_email)
  values (gen_random_uuid(), pg_temp.uid('cus'), 'Harmattan Club T4677', 't4677-harmattan-' || substr(md5(random()::text), 1, 8), 'stripe', 'US', 'USD', 'USD', 't4677@example.test')
  returning id into b;
  perform pg_temp.keep('BRAND', b);
  insert into public.brands (id, account_id, name, slug, payment_provider, pricing_region, pricing_currency, default_currency, contact_email)
  values (gen_random_uuid(), pg_temp.uid('cus2'), 'Lantern Room T4677', 't4677-lantern-' || substr(md5(random()::text), 1, 8), 'stripe', 'US', 'USD', 'USD', 't4677b@example.test')
  returning id into b;
  perform pg_temp.keep('BRAND2', b);
  -- (making the brand makes its account holder an accepted brand owner)
end;
$s$;


-- ═════════════════════════ #4677 TESTER ADVERSARIAL ═════════════════════════
-- Angles the implementor suite does not take:
--   A-ESC     every internal #4677 function refuses a signed-in host AT RUNTIME
--             (not only has_function_privilege); anon is refused the public ones.
--   A-HOSTILE hostile payloads: wrong JSON types, huge strings, unicode,
--             newlines, SQL meta, uppercase; optional fields are dropped, the
--             card title never carries anything but token words.
--   A-FLOOD   DISTINCT fingerprints: one user adds at most 5 new errors a day
--             (rework: was 30 an hour), the rest write nothing.
--   A-PEOPLE  owners Seth and Taofeek; the Support lead watches first; owners
--             off the team or no settings row -> no card, but listed unowned
--             (rework: the request is never invisible); owner never = watcher.
--   A-NEWREQ  New request refuses hosts and Work-board-only teammates, and a
--             refused request leaves no host conversation behind (atomic).
--   A-REPLY   spoofing: a host cannot post into another host's conversation, a
--             host cannot post as a staff member, and a soft-deleted message
--             does not ring the team.
--   A-BACKFILL the data step run again adds nothing.

insert into auth.users (id, email, email_confirmed_at) values
  ('46770000-0000-4000-a000-0000000000a1', 'lead.t4677adv@test.local', now()),
  ('46770000-0000-4000-a000-0000000000a2', 'adm2.t4677adv@test.local', now());
insert into tx_people (who, id, email) values
  ('led', '46770000-0000-4000-a000-0000000000a1', 'lead.t4677adv@test.local'),
  ('adm2', '46770000-0000-4000-a000-0000000000a2', 'adm2.t4677adv@test.local');

-- ───────────────────────────── A-ESC ─────────────────────────────
do $t$
declare f text; v text;
begin
  -- NOTE: on the local supabase/postgres 17.6.1.106 image, calling ANY
  -- SECURITY DEFINER function the role lacks EXECUTE on segfaults the backend
  -- (pre-existing, reproduced with a fresh one-line function), so refusals of
  -- definer functions are checked by privilege here and over HTTP separately.
  foreach f in array array['public.ops_ticket_json(uuid)', 'public.issue_4677_code_label(text)', 'public.issue_4677_screen_label(text)',
                           'public.issue_4677_app_error_title(text)', 'public.issue_4677_screen_title(text)', 'public.issue_4677_app_error_free_title(text,uuid)', 'public.issue_4677_topic_label(text)', 'public.issue_4677_team_candidates()',
                           'public.issue_4677_conversation_title(uuid)', 'public.issue_4677_host_reply()', 'public.issue_4677_support_ticket_request()'] loop
    perform pg_temp.chk('A-ESC', f || ': not executable by authenticated', has_function_privilege('authenticated', f, 'EXECUTE')::text, 'false');
    perform pg_temp.chk('A-ESC', f || ': not executable by anon', has_function_privilege('anon', f, 'EXECUTE')::text, 'false');
  end loop;
  -- Non-definer helpers refuse a host at runtime (safe to call).
  v := pg_temp.as_('cus', 'select public.issue_4677_code_label(''rate_limited'')');
  perform pg_temp.lk('A-ESC', 'host runtime refused: code_label', v, 'ERR:42501:%');
  v := pg_temp.as_('cus', 'select public.issue_4677_topic_label(''payouts'')');
  perform pg_temp.lk('A-ESC', 'host runtime refused: topic_label', v, 'ERR:42501:%');
  -- Every #4677 definer function pins search_path (no hijack through a temp schema).
  perform pg_temp.chk('A-ESC', 'every #4677 SECURITY DEFINER function pins search_path',
    (select count(*)::text from pg_proc p where (p.proname like 'issue_4677%' or p.proname in ('report_app_error', 'ops_ticket_json'))
       and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), '0');
  -- A host cannot widen its own grants through the settings table.
  v := pg_temp.as_('cus', 'update public.ops_request_settings set owner_emails = array[''cus.t4677@test.local''] returning 1');
  perform pg_temp.lk('A-ESC', 'host cannot rewrite who owns requests', v, 'ERR:42501:%');
  v := pg_temp.as_('ray', 'update public.ops_request_settings set owner_emails = array[''ray.t4677@test.local''] returning 1');
  perform pg_temp.lk('A-ESC', 'a Work board teammate cannot either', v, 'ERR:42501:%');
  v := pg_temp.as_('cus', 'insert into public.ops_app_error_reports (fingerprint, surface, screen, code) values (''host:x:y'', ''host'', ''x'', ''y'') returning 1');
  perform pg_temp.lk('A-ESC', 'host cannot forge a report row', v, 'ERR:42501:%');
  v := pg_temp.as_('cus', 'insert into public.ops_work_tickets (card_id, ticket_type, product_area, created_from) values (gen_random_uuid(), ''bug'', ''x'', ''app_error'') returning 1');
  perform pg_temp.lk('A-ESC', 'host cannot forge a ticket row', v, 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── A-HOSTILE ─────────────────────────────
do $t$
declare j jsonb; p jsonb; v_before bigint; v_cards_before bigint;
begin
  v_before := (select count(*) from public.ops_app_error_hits);
  v_cards_before := (select count(*) from public.ops_work_cards);
  foreach p in array array[
    'null'::jsonb, '[]'::jsonb, '"host"'::jsonb, '42'::jsonb, '{}'::jsonb,
    '{"surface":["host"],"screen":"home","code":"a_b"}'::jsonb,
    '{"surface":"host","screen":{"x":1},"code":"a_b"}'::jsonb,
    '{"surface":"host","screen":"home","code":7}'::jsonb,
    jsonb_build_object('surface', 'host', 'screen', 'home', 'code', repeat('a', 65)),
    jsonb_build_object('surface', 'host', 'screen', repeat('s', 100000), 'code', 'a_b'),
    '{"surface":"host","screen":"home","code":"drop table x;"}'::jsonb,
    '{"surface":"host","screen":"home","code":"a b"}'::jsonb,
    '{"surface":"host","screen":"home","code":"a\nb"}'::jsonb,
    '{"surface":"host","screen":"hömé","code":"a_b"}'::jsonb,
    '{"surface":"host","screen":"home","code":"_leading"}'::jsonb,
    '{"surface":"1host","screen":"home","code":"a_b"}'::jsonb,
    '{"surface":"host","screen":"home","code":"bisi@example.com"}'::jsonb,
    '{"surface":"host","screen":"<script>","code":"a_b"}'::jsonb,
    '{"surface":"host","screen":"a:b","code":"c"}'::jsonb,
    '{"surface":"host","screen":"a","code":"b:c"}'::jsonb,
    '{"surface":"business","screen":"home","code":"a_b"}'::jsonb] loop
    j := pg_temp.report('cus', p);
    perform pg_temp.chk('A-HOSTILE', 'refused as invalid: ' || left(p::text, 60), j::text, '{"ok": false, "reason": "invalid"}');
  end loop;
  perform pg_temp.chk('A-HOSTILE', 'no hit row from any refused payload', ((select count(*) from public.ops_app_error_hits) - v_before)::text, '0');
  perform pg_temp.chk('A-HOSTILE', 'no card from any refused payload', ((select count(*) from public.ops_work_cards) - v_cards_before)::text, '0');

  -- Accepted, with every optional field hostile: the optional fields are dropped.
  j := pg_temp.report('cus', jsonb_build_object('surface', ' HOST ', 'screen', 'Event_Live_Edit', 'code', 'PG_42501',
    'reference', 'x''); drop table y; --', 'route', 'javascript:alert(1)', 'app_version', repeat('9', 40),
    'platform', 'Windows', 'brand_id', 'not-a-uuid', 'message', 'Bisi Martins bisi@example.com card 4242'));
  perform pg_temp.chk('A-HOSTILE', 'uppercase and padded tokens are normalised and accepted', j->>'ok', 'true');
  perform pg_temp.chk('A-HOSTILE', 'the fingerprint is lower-case',
    (select count(*)::text from public.ops_app_error_reports where fingerprint = 'host:event_live_edit:pg_42501'), '1');
  perform pg_temp.chk('A-HOSTILE', 'hostile optional fields all dropped',
    (select (reference is null and route is null and app_version is null and platform is null and brand_id is null)::text
       from public.ops_app_error_hits where fingerprint = 'host:event_live_edit:pg_42501' order by id desc limit 1), 'true');
  perform pg_temp.chk('A-HOSTILE', 'no free text kept anywhere (an extra "message" key is ignored)',
    (select count(*)::text from public.ops_app_error_hits h where h.fingerprint = 'host:event_live_edit:pg_42501'
       and (coalesce(h.reference, '') || coalesce(h.route, '') || coalesce(h.app_version, '')) ~ '(bisi|4242|drop)'), '0');
  perform pg_temp.chk('A-HOSTILE', 'the card title comes from the server map, never the caller''s tokens',
    (select (w.title = 'From the app: A live event couldn''t be edited')::text
       from public.ops_app_error_reports r join public.ops_work_cards w on w.id = r.card_id
      where r.fingerprint = 'host:event_live_edit:pg_42501'), 'true');
  perform pg_temp.chk('A-HOSTILE', 'the card and its notices carry no message text',
    (select count(*)::text from public.ops_work_cards w join public.ops_app_error_reports r on r.card_id = w.id
      where r.fingerprint = 'host:event_live_edit:pg_42501' and (w.title || w.instructions) ~* '(bisi|4242|example\.com)'), '0');
  -- A valid route and version are kept (the drop is not over-eager).
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'event_live_edit', 'code', 'pg_42501',
    'reference', 'ABC234', 'route', '/event/[id]/edit', 'app_version', '1.3.0', 'platform', 'IOS', 'brand_id', pg_temp.id('BRAND')::text));
  perform pg_temp.chk('A-HOSTILE', 'well-formed optional fields are kept',
    (select reference || '|' || route || '|' || app_version || '|' || platform || '|' || (brand_id = pg_temp.id('BRAND'))::text
       from public.ops_app_error_hits where fingerprint = 'host:event_live_edit:pg_42501' order by id desc limit 1),
    'ABC234|/event/[id]/edit|1.3.0|ios|true');
end;
$t$;

-- ───────────────────────────── A-FLOOD ─────────────────────────────
do $t$
declare j jsonb; i integer; v_cards_before bigint; v_ok integer := 0; v_hits bigint;
begin
  v_hits := (select count(*) from public.ops_app_error_hits where user_id = pg_temp.uid('cus2') and created_at > now() - interval '1 hour');
  v_cards_before := (select count(*) from public.ops_work_cards w join public.ops_work_tickets t on t.card_id = w.id where t.created_from = 'app_error');
  for i in 1..40 loop
    j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'flood', 'code', 'flood_' || i));
    if j->>'ok' = 'true' then v_ok := v_ok + 1; end if;
  end loop;
  perform pg_temp.chk('A-FLOOD', 'distinct fingerprints: 5 new errors a day per user', v_ok::text, '5');
  perform pg_temp.chk('A-FLOOD', 'many codes on one screen open one request, not one per code',
    ((select count(*) from public.ops_work_cards w join public.ops_work_tickets t on t.card_id = w.id where t.created_from = 'app_error') - v_cards_before)::text, '1');
  perform pg_temp.chk('A-FLOOD', 'the refused reports left no report rows',
    (select count(*)::text from public.ops_app_error_reports where fingerprint like 'host:flood:%'), '5');
  -- Another user is not blocked by cus2's flood.
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'flood', 'code', 'flood_other'));
  perform pg_temp.chk('A-FLOOD', 'the limit is per user', j->>'ok', 'true');
end;
$t$;

-- ───────────────────────────── A-SEARCH ─────────────────────────────
do $t$
declare v text; j jsonb;
begin
  v := pg_temp.as_('cus', 'select public.issue_4677_request_search(''ABC234'')::text');
  perform pg_temp.lk('A-SEARCH', 'a host cannot search requests, even by their own reference', v, 'ERR:42501:%');
  v := pg_temp.as_('cus', format('select public.issue_4677_app_error_sightings(%L::uuid)::text', (select card_id from public.ops_app_error_groups where group_key = 'host:event_live_edit')));
  perform pg_temp.lk('A-SEARCH', 'a host cannot read who saw an error', v, 'ERR:42501:%');
  v := pg_temp.as_('ray', 'select public.issue_4677_request_search(''ABC234'')::text');
  perform pg_temp.lk('A-SEARCH', 'a Work-board-only teammate cannot search either', v, 'ERR:42501:%');
  v := pg_temp.as_('cus', 'select count(*)::text from public.ops_app_error_hits where reference = ''ABC234''');
  perform pg_temp.lk('A-SEARCH', 'a host cannot read sightings directly', v, 'ERR:42501:%');
  j := pg_temp.as_('kun', $q$select public.issue_4677_request_search('x''); drop table public.ops_app_error_hits; --')::text$q$)::jsonb;
  perform pg_temp.chk('A-SEARCH', 'a hostile query is only text: no match, nothing dropped',
    jsonb_array_length(j->'rows')::text || '/' || (to_regclass('public.ops_app_error_hits') is not null)::text, '0/true');
  v := pg_temp.as_('kun', format('select public.issue_4677_request_search(%L)::text', repeat('a', 81)));
  perform pg_temp.lk('A-SEARCH', 'an over-long query is refused', v, 'ERR:22023:%');
  j := pg_temp.as_('kun', 'select public.issue_4677_request_search(''abc2'')::text')::jsonb;
  perform pg_temp.chk('A-SEARCH', 'the reference search is case-insensitive and finds the start',
    (select string_agg(x->>'matched', ',') from jsonb_array_elements(j->'rows') x), 'ABC234');
end;
$t$;

-- ───────────────────────────── A-PEOPLE ─────────────────────────────
do $t$
declare j jsonb; v_card uuid; v_st uuid; v text; r jsonb;
begin
  -- led: an active teammate and Support lead; adm2: an active admin.
  insert into public.admin_team_members (email, role, status, accepted_at) values ('lead.t4677adv@test.local', 'growth', 'active', now());
  insert into public.support_staff (user_id, enabled, available, role) values (pg_temp.uid('led'), true, true, 'lead');
  insert into public.admin_users (email, role, status, accepted_at) values ('adm2.t4677adv@test.local', 'admin', 'active', now());

  -- Owners Seth and Taofeek; the Support lead is the first watcher who is not an owner.
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_both_owners', 'code', 'both_owners'));
  v_card := (select card_id from public.ops_app_error_reports where fingerprint = 'host:people_both_owners:both_owners');
  perform pg_temp.chk('A-PEOPLE', 'owned by Seth and Taofeek, watched by the Support lead',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'), 'seth.t4677@test.local,taofeek.t4677@test.local/lead.t4677adv@test.local');

  -- The same owner listed twice and a non-team address in the list: one owner each, never a watcher.
  update public.ops_request_settings set owner_emails = array['taofeek.t4677@test.local', 'taofeek.t4677@test.local', 'cus.t4677@test.local'] where id;
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_dupe_owner', 'code', 'dupe_owner'));
  v_card := (select card_id from public.ops_app_error_reports where fingerprint = 'host:people_dupe_owner:dupe_owner');
  perform pg_temp.chk('A-PEOPLE', 'a repeated owner counts once; a host address in the list is ignored',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'), 'taofeek.t4677@test.local/lead.t4677adv@test.local');

  -- Both owners off the team: no card, but never invisible.
  update public.ops_request_settings set owner_emails = array['seth.t4677@test.local', 'taofeek.t4677@test.local'] where id;
  update public.admin_users set status = 'revoked' where email = 'seth.t4677@test.local';
  update public.admin_team_members set status = 'revoked' where email = 'taofeek.t4677@test.local';
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_owners_gone', 'code', 'owners_gone'));
  perform pg_temp.chk('A-PEOPLE', 'owners off the team: no card (a lone teammate is never made owner)', j::text, '{"ok": true, "request": false}');
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'account', 'Login', 'Cannot sign in'));
  perform pg_temp.chk('A-PEOPLE', 'a host conversation still opens with no owner on the team', v, v_st::text);
  j := pg_temp.person('adm2', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('A-PEOPLE', 'any admin sees the conversation in Open, unowned',
    (select (x->>'unowned') || '/' || (x->>'waiting') from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st), 'true/us');
  perform pg_temp.chk('A-PEOPLE', 'and the app error, unowned, in From the app',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('led', 'select public.issue_4677_requests(''app'')::text')::jsonb->'rows') x
      where (x->>'unowned')::boolean and x->>'card_id' is null and x->>'title' = 'From the app: A Host app screen showed an error'), '1');

  -- The settings row is gone entirely: still never invisible.
  delete from public.ops_request_settings;
  update public.admin_users set status = 'active' where email = 'seth.t4677@test.local';
  update public.admin_team_members set status = 'active' where email = 'taofeek.t4677@test.local';
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'account', 'Login 2', 'Still cannot sign in'));
  perform pg_temp.chk('A-PEOPLE', 'no settings row: the host conversation still opens', v, v_st::text);
  perform pg_temp.chk('A-PEOPLE', 'no settings row: Support staff see it in Open',
    (select count(*)::text from jsonb_array_elements(pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb->'rows') x where (x->>'support_ticket_id')::uuid = v_st), '1');
  -- restore
  insert into public.ops_request_settings (id, owner_emails) values (true, array['seth.t4677@test.local', 'taofeek.t4677@test.local']);
end;
$t$;

-- ───────────────────────────── A-NEWREQ ─────────────────────────────
do $t$
declare v text; v_req jsonb; v_st_before bigint; v_conv_before bigint;
begin
  v_req := jsonb_build_object('title', 'Payout account needed', 'message', 'Please add a payout account.',
    'user_id', pg_temp.uid('cus2'), 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun')));
  v := pg_temp.person('cus', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-adv-host-0001'));
  perform pg_temp.lk('A-NEWREQ', 'a host cannot open a request to another host', v, 'ERR:42501:%');
  v := pg_temp.person('ray', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-adv-ray-00001'));
  perform pg_temp.lk('A-NEWREQ', 'a Work-board-only teammate cannot message a host', v, 'ERR:42501:support_required%');
  -- Support staff with a forged owner (a host, not a teammate): refused, and nothing kept.
  v_st_before := (select count(*) from public.support_tickets);
  v_conv_before := (select count(*) from public.conversations);
  v_req := jsonb_build_object('title', 'Payout account needed', 'message', 'Please add a payout account.',
    'user_id', pg_temp.uid('cus2'), 'owners', jsonb_build_array(pg_temp.email('cus')), 'watchers', jsonb_build_array(pg_temp.email('kun')));
  v := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-adv-forge-001'));
  perform pg_temp.lk('A-NEWREQ', 'a host email as owner is refused', v, 'ERR:%');
  perform pg_temp.chk('A-NEWREQ', 'the refused request left no host conversation', ((select count(*) from public.support_tickets) - v_st_before)::text, '0');
  perform pg_temp.chk('A-NEWREQ', 'nor a conversation row', ((select count(*) from public.conversations) - v_conv_before)::text, '0');
  -- Unknown keys and a non-uuid host are refused before anything is written.
  v := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text',
    jsonb_build_object('title', 'x y z', 'message', 'm', 'user_id', 'nope', 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun'))), 'T4677-adv-nouser-01'));
  perform pg_temp.lk('A-NEWREQ', 'no usable host or brand is refused', v, 'ERR:22023:invalid_request:%');
  v := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text',
    jsonb_build_object('title', 'x y z', 'message', 'm', 'user_id', pg_temp.uid('cus2'), 'visibility', 'internal'), 'T4677-adv-unknown-1'));
  perform pg_temp.lk('A-NEWREQ', 'an unknown field (visibility) is refused', v, 'ERR:22023:unknown_field:%');
end;
$t$;

-- ───────────────────────────── A-REPLY ─────────────────────────────
do $t$
declare v text; v_st uuid; v_conv uuid; v_card uuid; v_mentions bigint;
begin
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text',
    v_st, 'host', 'events', 'Event help', 'Hello there'));
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  update public.ops_work_cards set created_at = now() - interval '2 days', updated_at = now() - interval '2 days' where id = v_card;
  v_mentions := (select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card));
  -- Another host cannot post into cus's conversation.
  v := pg_temp.as_('cus2', format('insert into public.messages (conversation_id, sender_id, content, message_type) values (%L::uuid, %L::uuid, %L, %L) returning 1::text',
    v_conv, pg_temp.uid('cus2'), 'I am not in this conversation', 'text'));
  perform pg_temp.lk('A-REPLY', 'another host cannot post into the conversation', v, 'ERR:%');
  -- cus cannot post AS a staff member (which would hide the reply from the team).
  v := pg_temp.as_('cus', format('insert into public.messages (conversation_id, sender_id, content, message_type) values (%L::uuid, %L::uuid, %L, %L) returning 1::text',
    v_conv, pg_temp.uid('tao'), 'pretending to be staff', 'text'));
  perform pg_temp.lk('A-REPLY', 'a host cannot post as a staff member', v, 'ERR:%');
  -- A soft-deleted insert does not ring the team.
  insert into public.messages (conversation_id, sender_id, content, message_type, deleted_at) values (v_conv, pg_temp.uid('cus'), 'deleted', 'text', now());
  perform pg_temp.chk('A-REPLY', 'a deleted message does not reset the quiet timer', (select (updated_at < now() - interval '1 day')::text from public.ops_work_cards where id = v_card), 'true');
  perform pg_temp.chk('A-REPLY', 'nor ring anyone', ((select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card)) - v_mentions)::text, '0');
  -- Hosts never insert support messages directly (messages_support_server_path_only):
  v := pg_temp.as_('cus', format('insert into public.messages (conversation_id, sender_id, content, message_type) values (%L::uuid, %L::uuid, %L, %L) returning 1::text',
    v_conv, pg_temp.uid('cus'), 'Any update?', 'text'));
  perform pg_temp.lk('A-REPLY', 'even the owner host cannot insert directly (server path only)', v, 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── A-BACKFILL ─────────────────────────────
do $t$
declare v_before bigint; r record; v_card uuid; v_made integer := 0;
begin
  v_before := (select count(*) from public.ops_work_cards);
  -- The migration's data step, verbatim, run again.
  FOR r IN SELECT st.id FROM public.support_tickets st
            WHERE st.status NOT IN ('resolved','closed')
              AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                               WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket'
                                 AND w.status <> 'done' AND w.archived_at IS NULL)
            ORDER BY st.created_at, st.id LOOP
    v_card := public.issue_4677_request_for_conversation(r.id, false);
    IF v_card IS NOT NULL THEN v_made := v_made + 1; END IF;
  END LOOP;
  -- A second pass must add nothing.
  v_before := (select count(*) from public.ops_work_cards);
  FOR r IN SELECT st.id FROM public.support_tickets st
            WHERE st.status NOT IN ('resolved','closed')
              AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                               WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket'
                                 AND w.status <> 'done' AND w.archived_at IS NULL)
            ORDER BY st.created_at, st.id LOOP
    PERFORM public.issue_4677_request_for_conversation(r.id, false);
  END LOOP;
  perform pg_temp.chk('A-BACKFILL', 'the data step run twice adds nothing the second time', ((select count(*) from public.ops_work_cards) - v_before)::text, '0');
  perform pg_temp.chk('A-BACKFILL', 'every open conversation has exactly one open request',
    (select count(*)::text from public.support_tickets st where st.status not in ('resolved','closed')
       and (select count(*) from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id
             where l.kind = 'support_conversation' and l.target_id = st.id and w.kind = 'ticket' and w.status <> 'done' and w.archived_at is null) <> 1), '0');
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
  if v_all < 50 then raise exception '#4677 tester recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4677 tester: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4677 tester adversarial: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
