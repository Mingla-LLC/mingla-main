-- MINGLA-INVARIANT: I-4677-APP-ERROR-AUTHENTICATED-ONLY | issue #4677 | report_app_error acts only for signed-in Host brand members and teammates, refuses tokens with a colon, drops a non-member brand, caps 30 reports per user an hour, 5 new errors per user a day and 200 per screen an hour, titles from a server map only with no ref suffix, and never raises (T-AUTH, T-VALID, T-BRAND, T-RATE, T-CAPS, T-TITLE).
-- MINGLA-INVARIANT: I-4677-APP-ERROR-ONE-REQUEST-PER-SCREEN | issue #4677 | app errors open one request per surface:screen: a new code on the same screen counts on the same open request and is listed inside it with per-code detail rows kept; a sighting reopens the screen's request when it closed 7 days ago or less, and opens a fresh one, counted afresh, when it closed longer ago (T-GROUP, T-NOFAIL here).
-- MINGLA-INVARIANT: I-4677-APP-ERROR-LIVE | issue #4677 | every accepted app error report touches ops_app_error_signals (published on supabase_realtime), which Support staff and Work board users can read and nobody else can read or write (T-LIVE here).
-- MINGLA-INVARIANT: I-4677-SIGHTINGS-STAFF-ONLY | issue #4677 | who saw an app error (name, brand, reference, cause, version, route) and the reference search are returned only to Support staff through issue_4677_app_error_sightings and issue_4677_request_search; a Work-board-only teammate, a host and an Explorer are refused 42501 (T-SIGHT, T-SEARCH here).
-- MINGLA-INVARIANT: I-4677-REQUEST-ALWAYS-PEOPLED | issue #4677 | an automatic request (app error or host conversation) is owned by every listed request owner on the team (Seth and Taofeek; whoever is left when one is not) with one watcher who is not an owner, making one never fails the host's write, and with no owner on the team the conversation or app error is still listed unowned in the Support panel (T-CREATE, T-NOFAIL, T-PEOPLE, T-UNOWNED here).
-- MINGLA-INVARIANT: I-4677-REQUEST-TITLE-FROM-HOST | issue #4677 | a host's request card is titled "Message from {first name} ({brand})" and never carries the host's words; the Support panel shows admins and Support staff the host's words instead (the subject they typed, else their first message's first line with dangling words, links and labels removed, at most 80 characters with an ellipsis) and Work-board-only teammates the card title; staff-typed, internal, app error and retyped titles are never replaced (T-TITLE-MSG, T-TITLE-ROLE, T-ROUND2 here).
-- MINGLA-INVARIANT: I-4677-SAFE-TAKEOVER | issue #4677 | claim_support_ticket refuses (PT409 claimed_by_other, the holder's name) a conversation another staff member holds unless take_over is true, the two-argument form never takes over, a takeover writes an internal note, and the host sees "{name} from Mingla joined" (T-CLAIM here).
-- MINGLA-INVARIANT: I-4677-ONE-ASSIGNEE | issue #4677 | a request's conversation holder (assigned_staff_id) is its first owner and the owners move the holder: claim or takeover makes the claimer an owner and drops a previous holder who is not a default owner, default owners stay co-owners, taking the holder off hands it on or back to the queue, adding a Support owner to an unclaimed request makes them the holder (T-ASSIGN here).
-- MINGLA-INVARIANT: I-4677-STATUS-COLUMN-SYNC | issue #4677 | a request with one host conversation is Waiting on us (To do, conversation open), Waiting on host (In progress, conversation pending) or Closed (Done); Send and wait, a host reply, a board move, a close into In review and the Status picker keep the two in step both ways, quietly; a plain Send keeps it Waiting on us; a host message always moves the card to To do; bug tickets with several conversations and internal requests never sync (T-SYNC, T-ROUND2 here).
-- MINGLA-INVARIANT: I-4677-STAFF-ONLY-SYSTEM-LINES | issue #4677 | "Reopened automatically" is stored internal, so a host never reads it while Support staff do; "{name} from Mingla joined" stays visible to the host; the Support panel's last line is a person's message, never a system line (T-ROUND2 here).
-- MINGLA-INVARIANT: I-4677-REQUESTS-STAFF-ONLY | issue #4677 | the Support panel and request rows are read only by Support staff and Work board users, and host words only by Support staff (T-RLS, T-LIST here).
--
-- Issue #4677 (parts B and E, server) -- implementor suite for
-- 20281223004677_issue_4677_app_error_requests.sql and
-- 20281223014677_issue_4677_support_requests_in_work.sql on the fully
-- replayed PG17 schema. Everything is rolled back.
--
--   T-AUTH     grants: authenticated only, SECURITY DEFINER, search_path pinned.
--   T-VALID    bad tokens refused with {ok:false, reason:invalid}; bad optional fields dropped.
--   T-CHECK    created_from accepts app_error, refuses anything else.
--   T-CREATE   the first report opens one request (kind ticket, app_error, plain title, owned by Seth and Taofeek from the settings row, a teammate watching).
--   T-DEDUPE   later reports count on the same request; one hit row each; no new card.
--   T-BRAND    a brand the caller is not a member of is dropped; a member's brand is kept.
--   T-RATE     the 31st report in an hour is {ok:false, reason:rate_limited}, not an error.
--   T-NOFAIL   with nobody to own it, no card is made and the report still answers ok.
--   T-PEOPLE   one listed owner gone: the other owns it; no admins: teammates own and watch; only the two owners active: one watches; no settings row: listed unowned, never dropped.
--   T-UNOWNED  no listed owner on the team: the host conversation is listed unowned in Open, then owned once an owner is back.
--   T-CAPS     Host brand members and teammates only; 5 new errors per user per day; 200 reports per error per hour; notices only at opening and 10 sightings.
--   T-TITLE    titles come from the server map, never caller tokens; unknown code and screen read "A Host app screen showed an error".
--   T-CONV     a host conversation opens one request; calling again attaches, never duplicates.
--   T-REPLY    a host reply resets the quiet timer and notifies the owner; a staff reply does not.
--   T-REOPEN   a host reply on a closed request opens a new one.
--   T-BACKFILL an open internal-only conversation moves onto Work once (idempotent).
--   T-LIST     Support staff read host names and the last message; a Work board user reads rows without them; a request Mingla started is source staff, not host.
--   T-RLS      a customer is refused the panel and reads no request rows or report rows.
--   T-NEWREQ   Message a host: one conversation and one linked card; replay returns the same; non-support refused.
--   T-DEFAULTS who owns new requests (retest 7299023605 P2-2): the seed
--              guess matches a plain address prefix (a full-name address
--              like taofeekobafemibabatunde@ counts), never an inactive or
--              invited person; issue_4677_default_owners_set is admin-only
--              and in person, refuses inactive people and an empty list;
--              the panel's default_owners drops an inactive owner (the
--              fewer-than-two warning state) and can_set_default_owners is
--              true for an admin only.
--   T-TITLE-MSG walkthrough: titles from the host's first message (links,
--              empty, long), the fallback, staff-typed and retyped titles
--              kept, the pre-walkthrough title backfilled.
--   T-CLAIM    live support: Take it, refusal with the holder's name,
--              takeover with its note, "{name} from Mingla joined", the
--              unclaimed queue first and counted, the old two-argument claim.
--   T-ASSIGN   live support: one assignee, owners and holder in step both ways.
--   T-TITLE-ROLE the host's first line reaches admins and Support staff
--              only; the card title never carries it.
--   T-SYNC     walkthrough: status and board column in step both ways;
--              Send keeps Waiting on us; Send and wait, host reply, board
--              moves (quiet), close and reopen; bug tickets and internal
--              requests untouched; Message a host starts Waiting on host.
--   T-ROUND2   walkthrough round 2: dangling labels, the host's subject
--              first, every status path with its column, the last line
--              never a system line, the reopen line staff-only.
--   T-GROUP    one request per screen: a second code counts on it and is listed inside it;
--              closed 7 days ago or less: reopened; longer ago: a fresh request.
--   T-LIVE     the live signal row: written on every report, published, read by staff only.
--   T-SIGHT    sightings newest first with name, brand, reference, cause; staff only.
--   T-SEARCH   reference (any case, whole or start), host and brand name; staff only.
--   T-GUARD    regression guard: a person's and an agent's add_work and
--              update_work (the mingla connector's path) still make and change
--              ordinary cards in To do; add_work still refuses kind ticket; the
--              demo booking still makes its automatic card; ordinary cards and
--              other tickets carry no app_error object and never list as requests.
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('kun',  '46770000-0000-4000-a000-000000000001', 'kunle.t4677@test.local'),
  ('sth',  '46770000-0000-4000-a000-000000000007', 'seth.t4677@test.local'),
  ('tao',  '46770000-0000-4000-a000-000000000002', 'taofeek.t4677@test.local'),
  ('ray',  '46770000-0000-4000-a000-000000000003', 'ray.t4677@test.local'),
  ('cus',  '46770000-0000-4000-a000-000000000004', 'cus.t4677@test.local'),
  ('cus2', '46770000-0000-4000-a000-000000000005', 'cus2.t4677@test.local'),
  ('exp',  '46770000-0000-4000-a000-000000000006', 'exp.t4677@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
-- sth, kun: admins (Support staff through admin_users). tao: growth + Support
-- staff. ray: growth (Work board, not Support). cus, cus2: hosts (each on
-- their own brand). exp: an Explorer-only account (no brand, not the team).
insert into public.admin_users (email, role, status, accepted_at) values ('seth.t4677@test.local', 'admin', 'active', now()), ('kunle.t4677@test.local', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values
  ('taofeek.t4677@test.local', 'growth', 'active', now()), ('ray.t4677@test.local', 'growth', 'active', now());
insert into public.support_staff (user_id, enabled, available, role) values ('46770000-0000-4000-a000-000000000002', true, true, 'staff');
-- Seth's call (#4677): every automatic request is owned by Seth and Taofeek.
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
-- A card's owners or watchers, sorted, comma-joined.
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

-- A brand cus belongs to and cus2 does not (cus2 has its own: report_app_error
-- acts only for Host brand members and teammates).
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

-- ───────────────────────────── T-AUTH ─────────────────────────────
do $t$
declare f text;
begin
  foreach f in array array['public.report_app_error(jsonb)', 'public.issue_4677_requests(text)', 'public.issue_4677_request_create(jsonb,text)', 'public.issue_4677_support_holder_names(uuid[])',
                           'public.issue_4677_app_error_sightings(uuid)', 'public.issue_4677_request_search(text)', 'public.issue_4677_signal_reader()'] loop
    perform pg_temp.chk('T-AUTH', f || ': anon cannot execute', has_function_privilege('anon', f, 'EXECUTE')::text, 'false');
    perform pg_temp.chk('T-AUTH', f || ': authenticated can execute', has_function_privilege('authenticated', f, 'EXECUTE')::text, 'true');
    perform pg_temp.chk('T-AUTH', f || ': security definer with search_path pinned',
      (select (p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))::text from pg_proc p where p.oid = f::regprocedure), 'true');
  end loop;
  perform pg_temp.chk('T-AUTH', 'PUBLIC cannot execute report_app_error',
    (select exists (select 1 from aclexplode((select proacl from pg_proc where oid = 'public.report_app_error(jsonb)'::regprocedure)) a where a.grantee = 0)::text), 'false');
  foreach f in array array['public.issue_4677_request_for_conversation(uuid,boolean)', 'public.issue_4677_request_people(text,text[])', 'public.issue_4677_request_rows(text,boolean,boolean)',
                           'public.issue_4677_team_candidates()', 'public.issue_4677_conversation_title(uuid)', 'public.issue_4677_code_label(text)',
                           'public.issue_4677_screen_label(text)', 'public.issue_4677_app_error_title(text)',
                           'public.issue_4677_screen_title(text)', 'public.issue_4677_app_error_free_title(text,uuid)',
                           'public.issue_4677_message_title(text)', 'public.issue_4677_host_fallback_title(uuid)', 'public.issue_4677_request_title_follow(uuid)',
                           'public.issue_4677_request_conversation(uuid)', 'public.issue_4677_request_card_follow(uuid,text,text)',
                           'public.issue_4677_host_words_title(uuid)', 'public.issue_4677_display_title(text,boolean,text,boolean,uuid,integer)',
                           'public.issue_4677_host_subject(text,text)', 'public.issue_4677_host_first_message(uuid)',
                           'public.issue_4677_staff_only_system_line()',
                           'public.issue_4677_staff_name(uuid)', 'public.issue_4677_user_team_email(uuid)', 'public.issue_4677_team_user(text)',
                           'public.issue_4677_is_default_owner(text)', 'public.issue_4677_joined_line(uuid,uuid)',
                           'public.issue_4677_assignee_to_cards(uuid,uuid,uuid)', 'public.issue_4677_owners_to_assignee(uuid,text)',
                           'public.claim_support_ticket(uuid,uuid,boolean)'] loop
    perform pg_temp.chk('T-AUTH', f || ': internal, authenticated cannot execute', has_function_privilege('authenticated', f, 'EXECUTE')::text, 'false');
  end loop;
end;
$t$;

-- ───────────────────────────── T-VALID / T-CHECK ─────────────────────────────
do $t$
declare j jsonb; v text;
begin
  j := pg_temp.report('cus', '{"surface":"host","screen":"Edit Event!","code":"x"}');
  perform pg_temp.chk('T-VALID', 'a screen that is not a token is refused', j::text, '{"ok": false, "reason": "invalid"}');
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'edit_event', 'code', repeat('a', 65)));
  perform pg_temp.chk('T-VALID', 'a code over 64 characters is refused', j->>'reason', 'invalid');
  j := pg_temp.report('cus', '{"surface":"host","screen":"edit_event"}');
  perform pg_temp.chk('T-VALID', 'a missing code is refused', j->>'reason', 'invalid');
  j := pg_temp.report('cus', '{"surface":"host; drop table x","screen":"edit_event","code":"c"}');
  perform pg_temp.chk('T-VALID', 'a surface that is not a token is refused', j->>'reason', 'invalid');
  j := pg_temp.report('cus', '"not an object"');
  perform pg_temp.chk('T-VALID', 'a payload that is not an object is refused', j->>'reason', 'invalid');
  -- No ':' inside a token: host:a:b+c and host:a+b:c can never collide.
  j := pg_temp.report('cus', '{"surface":"host","screen":"a:b","code":"c"}');
  perform pg_temp.chk('T-VALID', 'a screen with a colon is refused', j->>'reason', 'invalid');
  j := pg_temp.report('cus', '{"surface":"host","screen":"a","code":"b:c"}');
  perform pg_temp.chk('T-VALID', 'a code with a colon is refused', j->>'reason', 'invalid');
  j := pg_temp.report('cus', '{"surface":"explorer","screen":"edit_event","code":"c"}');
  perform pg_temp.chk('T-VALID', 'an unknown surface is refused', j->>'reason', 'invalid');
  perform pg_temp.chk('T-VALID', 'refused reports leave no rows', (select count(*)::text from public.ops_app_error_hits where user_id = pg_temp.uid('cus')), '0');
  -- Optional fields that are not well formed are dropped, the report kept.
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'guest_list', 'code', 'cash_close_reconcile_mismatch',
    'reference', 'ref with spaces <b>', 'route', 'javascript:alert(1)', 'app_version', '1.3.2', 'platform', 'symbian', 'brand_id', 'not-a-uuid', 'message', 'secret text'));
  perform pg_temp.chk('T-VALID', 'a report with bad optional fields is kept', j->>'ok', 'true');
  perform pg_temp.chk('T-VALID', 'bad reference, route, platform and brand are dropped; good version kept',
    (select concat_ws('|', coalesce(reference, 'null'), coalesce(route, 'null'), coalesce(platform, 'null'), coalesce(brand_id::text, 'null'), app_version)
       from public.ops_app_error_hits where user_id = pg_temp.uid('cus') and fingerprint = 'host:guest_list:cash_close_reconcile_mismatch'), 'null|null|null|null|1.3.2');
  perform pg_temp.chk('T-VALID', 'no message text is stored anywhere in the hit row',
    (select (to_jsonb(h)::text like '%secret text%')::text from public.ops_app_error_hits h where user_id = pg_temp.uid('cus')), 'false');
  -- created_from
  begin
    update public.ops_work_tickets set created_from = 'bogus' where card_id = (select card_id from public.ops_app_error_reports where fingerprint = 'host:guest_list:cash_close_reconcile_mismatch');
    v := 'accepted';
  exception when check_violation then v := 'refused';
  end;
  perform pg_temp.chk('T-CHECK', 'created_from refuses an unknown source', v, 'refused');
  perform pg_temp.chk('T-CHECK', 'created_from app_error is stored',
    (select t.created_from from public.ops_work_tickets t join public.ops_app_error_reports r on r.card_id = t.card_id
      where r.fingerprint = 'host:guest_list:cash_close_reconcile_mismatch'), 'app_error');
end;
$t$;

-- ───────────────────────────── T-CREATE / T-DEDUPE / T-BRAND ─────────────────────────────
do $t$
declare j jsonb; v_card uuid; v_before bigint;
begin
  v_before := (select count(*) from public.ops_work_cards);
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'edit_event', 'code', 'mingla_tos_not_accepted',
    'reference', 'REF-AB12', 'route', '/event/abc/edit', 'app_version', '1.3.2', 'platform', 'ios', 'brand_id', pg_temp.id('BRAND')));
  perform pg_temp.chk('T-CREATE', 'first report answers ok with a request', j::text, '{"ok": true, "request": true}');
  select card_id into v_card from public.ops_app_error_reports where fingerprint = 'host:edit_event:mingla_tos_not_accepted';
  perform pg_temp.keep('APP', v_card);
  perform pg_temp.chk('T-CREATE', 'one card made', ((select count(*) from public.ops_work_cards) - v_before)::text, '1');
  perform pg_temp.chk('T-CREATE', 'kind ticket, type bug, created from app_error',
    (select w.kind || '/' || t.ticket_type || '/' || t.created_from from public.ops_work_cards w join public.ops_work_tickets t on t.card_id = w.id where w.id = v_card), 'ticket/bug/app_error');
  perform pg_temp.chk('T-CREATE', 'title in plain English from the screen, no ref suffix',
    (select title from public.ops_work_cards where id = v_card), 'From the app: An event couldn''t be edited');
  perform pg_temp.chk('T-CREATE', 'owned by both listed owners (Seth and Taofeek)', pg_temp.ppl(v_card, 'owner'), pg_temp.email('sth') || ',' || pg_temp.email('tao'));
  perform pg_temp.chk('T-CREATE', 'watched by a teammate who is not an owner (#4571 needs one)', pg_temp.ppl(v_card, 'watcher'), pg_temp.email('kun'));
  perform pg_temp.chk('T-CREATE', 'made by Mingla (system), not a person', (select created_by || '/' || created_via from public.ops_work_cards where id = v_card), 'system@usemingla.com/system');
  perform pg_temp.chk('T-CREATE', 'both owners and the watcher are told in Work (Admin-only notices, no push)',
    (select count(*)::text || '/' || bool_and(not push)::text from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card) and target_user_id in (pg_temp.uid('sth'), pg_temp.uid('kun'), pg_temp.uid('tao'))), '3/true');
  perform pg_temp.chk('T-CREATE', 'card JSON carries the app_error object with seen count 1',
    (select (public.ops_card_json(w, current_date)->'ticket'->'app_error'->>'seen_count') from public.ops_work_cards w where w.id = v_card), '1');
  perform pg_temp.chk('T-BRAND', 'a member''s brand is kept on the hit and linked on the card',
    (select (h.brand_id = pg_temp.id('BRAND'))::text || '/' || exists (select 1 from public.ops_work_links l where l.card_id = v_card and l.kind = 'brand' and l.target_id = pg_temp.id('BRAND'))::text
       from public.ops_app_error_hits h where h.user_id = pg_temp.uid('cus') and h.fingerprint = 'host:edit_event:mingla_tos_not_accepted'), 'true/true');
  -- cus2 is not a member of the brand: it is dropped.
  -- cus2 is a host on another brand.
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'edit_event', 'code', 'mingla_tos_not_accepted', 'brand_id', pg_temp.id('BRAND'), 'reference', 'REF-CD34'));
  perform pg_temp.chk('T-DEDUPE', 'second report answers ok', j->>'ok', 'true');
  perform pg_temp.chk('T-BRAND', 'a non-member''s brand is dropped',
    (select coalesce(brand_id::text, 'null') from public.ops_app_error_hits where user_id = pg_temp.uid('cus2')), 'null');
  perform pg_temp.chk('T-DEDUPE', 'no new card', ((select count(*) from public.ops_work_cards) - v_before)::text, '1');
  perform pg_temp.chk('T-DEDUPE', 'seen count 2, two hits, same card',
    (select r.seen_count::text || '/' || (select count(*) from public.ops_app_error_hits h where h.fingerprint = r.fingerprint and h.card_id = v_card)::text
       from public.ops_app_error_reports r where r.fingerprint = 'host:edit_event:mingla_tos_not_accepted'), '2/2');
  perform pg_temp.chk('T-DEDUPE', 'reporters are ids only: user, brand, reference, time',
    (select string_agg(h.reference, ',' order by h.id) from public.ops_app_error_hits h where h.card_id = v_card), 'REF-AB12,REF-CD34');
end;
$t$;

-- ───────────────────────────── T-RATE ─────────────────────────────
do $t$
declare j jsonb; i integer; v_ok integer := 0; v_err integer := 0;
begin
  -- cus has 2 accepted reports so far; 28 more reach 30.
  for i in 1..28 loop
    j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'home', 'code', 'rate_check'));
    if j->>'ok' = 'true' then v_ok := v_ok + 1; end if;
  end loop;
  perform pg_temp.chk('T-RATE', '30 reports in an hour are accepted', v_ok::text, '28');
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'home', 'code', 'rate_check'));
  perform pg_temp.chk('T-RATE', 'the 31st is rate_limited, not an error', j::text, '{"ok": false, "reason": "rate_limited"}');
  perform pg_temp.chk('T-RATE', 'the refused one left no row', (select count(*)::text from public.ops_app_error_hits where user_id = pg_temp.uid('cus')), '30');
  -- An hour later the window has moved.
  update public.ops_app_error_hits set created_at = created_at - interval '61 minutes' where user_id = pg_temp.uid('cus');
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'home', 'code', 'rate_check'));
  perform pg_temp.chk('T-RATE', 'after an hour the user may report again', j->>'ok', 'true');
end;
$t$;

-- ───────────────────────────── T-NOFAIL ─────────────────────────────
do $t$
declare j jsonb; v_before bigint; v_card uuid;
begin
  -- Nobody left on the team to own and watch: no card, still ok.
  update public.admin_users set status = 'revoked' where status = 'active';
  update public.admin_team_members set status = 'revoked' where status = 'active';
  v_before := (select count(*) from public.ops_work_cards);
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'payouts', 'code', 'nobody_home'));
  perform pg_temp.chk('T-NOFAIL', 'with no owner to give it, the report answers ok without a request', j::text, '{"ok": true, "request": false}');
  perform pg_temp.chk('T-NOFAIL', 'and no card is made', ((select count(*) from public.ops_work_cards) - v_before)::text, '0');
  perform pg_temp.chk('T-NOFAIL', 'a host conversation still opens, with no request',
    (select (pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text',
       gen_random_uuid(), 'host', 'payouts', 'Nobody home', 'Is anyone there?')) not like 'ERR:%')::text), 'true');
  perform pg_temp.chk('T-NOFAIL', 'still no card', ((select count(*) from public.ops_work_cards) - v_before)::text, '0');
  update public.admin_users set status = 'active' where email in ('seth.t4677@test.local', 'kunle.t4677@test.local');
  update public.admin_team_members set status = 'active' where email in ('taofeek.t4677@test.local', 'ray.t4677@test.local');
  -- The next report of the same error makes its request.
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'payouts', 'code', 'nobody_home'));
  perform pg_temp.chk('T-NOFAIL', 'once the team is back, the next report opens the request', j::text, '{"ok": true, "request": true}');
  perform pg_temp.chk('T-NOFAIL', 'and it counts both sightings',
    (select seen_count::text from public.ops_app_error_groups where group_key = 'host:payouts'), '2');
  -- Closed, then seen again within 7 days: the same request reopens and keeps counting.
  v_card := (select card_id from public.ops_app_error_groups where group_key = 'host:payouts');
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now(), closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'payouts', 'code', 'nobody_home'));
  perform pg_temp.chk('T-NOFAIL', 'seen again within 7 days of closing: the same request reopens, still counting',
    (select (g.card_id = v_card)::text || '/' || w.status || '/' || g.seen_count::text from public.ops_app_error_groups g join public.ops_work_cards w on w.id = g.card_id where g.group_key = 'host:payouts'), 'true/todo/3');
  perform pg_temp.chk('T-NOFAIL', 'the reopening is recorded on the card as Mingla',
    (select count(*)::text from public.ops_work_events where card_id = v_card and action = 'reopened' and actor_email = 'system@usemingla.com'), '1');
  -- Closed more than 7 days ago: a fresh request, counted afresh; the old one keeps its history.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now() - interval '8 days', closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'payouts', 'code', 'nobody_home'));
  perform pg_temp.chk('T-NOFAIL', 'seen again more than 7 days after closing: a new request, counted afresh, the old one still closed',
    (select (g.card_id <> v_card)::text || '/' || g.seen_count::text || '/' || (select status from public.ops_work_cards where id = v_card)
       from public.ops_app_error_groups g where g.group_key = 'host:payouts'), 'true/1/done');
end;
$t$;

-- ───────────────────────────── T-CONV / T-REPLY / T-REOPEN ─────────────────────────────
do $t$
declare v text; v_st uuid; v_card uuid; v_card2 uuid; v_conv uuid; v_n bigint;
begin
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
    v_st, 'host', 'payouts', 'Payout pending', 'My payout account still says pending.', '{}', '{}', pg_temp.id('BRAND')));
  perform pg_temp.chk('T-CONV', 'the host creates a conversation', v, v_st::text);
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  perform pg_temp.keep('REQ', v_card);
  perform pg_temp.keep('ST', v_st);
  perform pg_temp.chk('T-CONV', 'one request opened and linked', (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '1');
  perform pg_temp.chk('T-CONV', 'request: ticket, question, Payouts, from a conversation',
    (select w.kind || '/' || t.ticket_type || '/' || t.product_area || '/' || t.created_from from public.ops_work_cards w join public.ops_work_tickets t on t.card_id = w.id where w.id = v_card),
    'ticket/question/Payouts/conversation');
  -- Walkthrough (Seth), then his privacy call: the card is titled plainly; the host's words are not on it.
  perform pg_temp.chk('T-CONV', 'the card title is the plain one, never the host''s words', (select title from public.ops_work_cards where id = v_card), public.issue_4677_host_fallback_title(v_st));
  perform pg_temp.chk('T-CONV', 'no host words in the instructions', (select (instructions like '%pending%')::text from public.ops_work_cards where id = v_card), 'false');
  perform pg_temp.chk('T-CONV', 'owners Seth and Taofeek, watcher a teammate',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'),
    pg_temp.email('sth') || ',' || pg_temp.email('tao') || '/' || pg_temp.email('kun'));
  perform pg_temp.chk('T-CONV', 'one New request notice each (the first message is not announced twice)',
    (select count(*)::text from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card) and target_user_id = pg_temp.uid('kun')), '1');
  perform pg_temp.chk('T-CONV', 'create or attach: asking again returns the same card',
    (public.issue_4677_request_for_conversation(v_st, false) = v_card)::text, 'true');
  perform pg_temp.chk('T-CONV', 'still one request', (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '1');

  -- T-REPLY: a host reply on a later request.
  update public.ops_work_cards set updated_at = now() - interval '2 days' where id = v_card;
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  -- (a later transaction in real life: the card was made "before now")
  update public.ops_work_cards set created_at = now() - interval '2 days' where id = v_card;
  insert into public.messages (conversation_id, sender_id, content, message_type, created_at) values (v_conv, pg_temp.uid('cus'), 'It shows active now. Will Saturday''s money come?', 'text', now() + interval '30 seconds');
  perform pg_temp.chk('T-REPLY', 'the host reply resets the quiet timer', (select (updated_at = now())::text from public.ops_work_cards where id = v_card), 'true');
  perform pg_temp.chk('T-REPLY', 'it is recorded on the card', (select count(*)::text from public.ops_work_events where card_id = v_card and action = 'updated' and body like '%replied in Conversation%'), '1');
  perform pg_temp.chk('T-REPLY', 'owners and watcher get a Work notice',
    (select count(*)::text from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card) and target_user_id in (pg_temp.uid('sth'), pg_temp.uid('kun'), pg_temp.uid('tao')) and body_excerpt like '%replied%'), '3');
  perform pg_temp.chk('T-REPLY', 'the notice carries no host words',
    (select count(*)::text from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card) and body_excerpt like '%Saturday%'), '0');
  update public.ops_work_cards set updated_at = now() - interval '2 days' where id = v_card;
  insert into public.messages (conversation_id, sender_id, content, message_type) values (v_conv, pg_temp.uid('tao'), 'Yes, it is on its way.', 'text');
  perform pg_temp.chk('T-REPLY', 'a staff reply does not reset the timer', (select (updated_at < now() - interval '1 day')::text from public.ops_work_cards where id = v_card), 'true');
  insert into public.messages (conversation_id, sender_id, content, message_type, is_internal) values (v_conv, pg_temp.uid('cus'), 'internal?', 'text', true);
  perform pg_temp.chk('T-REPLY', 'an internal message does not reset the timer', (select (updated_at < now() - interval '1 day')::text from public.ops_work_cards where id = v_card), 'true');

  -- T-REOPEN: closed request, host writes again.
  perform set_config('ops.review_confirmed', 'on', true);  -- a direct close (the watcher's confirm)
  update public.ops_work_cards set status = 'done', closed_at = now(), closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  insert into public.messages (conversation_id, sender_id, content, message_type, created_at) values (v_conv, pg_temp.uid('cus'), 'One more thing.', 'text', now() + interval '1 minute');
  select w.id into v_card2 from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id
   where l.kind = 'support_conversation' and l.target_id = v_st and w.status <> 'done';
  perform pg_temp.chk('T-REOPEN', 'a host reply on a closed request opens a new one', (v_card2 is not null and v_card2 <> v_card)::text, 'true');
  perform pg_temp.chk('T-REOPEN', 'it is told once', (select count(*)::text from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card2) and target_user_id = pg_temp.uid('kun')), '1');
end;
$t$;

-- ───────────────────────────── T-BACKFILL ─────────────────────────────
do $t$
declare v_conv uuid; v_st uuid; v_made integer; v_again uuid; v_n bigint;
begin
  -- An open "Internal only" staff conversation, as #1026 to #1030 are in production.
  v_conv := gen_random_uuid(); v_st := gen_random_uuid();
  insert into public.conversations (id, type, linked_entity_type, name, created_by) values (v_conv, 'group', 'support', 'Check the refund rule', pg_temp.uid('tao'));
  insert into public.support_tickets (id, requester_user_id, requester_segment, subject, status, conversation_id, origin, visibility, created_by, assigned_staff_id, last_sender_kind)
  values (v_st, null, 'business', 'Check the refund rule before Friday', 'open', v_conv, 'staff', 'internal', pg_temp.uid('tao'), pg_temp.uid('tao'), 'staff');
  perform pg_temp.chk('T-BACKFILL', 'a staff conversation opens no request by itself',
    (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '0');
  -- The migration's data step, run twice.
  for i in 1..2 loop
    perform public.issue_4677_request_for_conversation(st.id, false) from public.support_tickets st
     where st.status not in ('resolved','closed')
       and not exists (select 1 from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id
                        where l.kind = 'support_conversation' and l.target_id = st.id and w.kind = 'ticket' and w.status <> 'done' and w.archived_at is null);
  end loop;
  perform pg_temp.chk('T-BACKFILL', 'the internal conversation is on Work once, after two runs',
    (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '1');
  perform pg_temp.chk('T-BACKFILL', 'internal request: task, owned by Seth and Taofeek (its assignee is one), titled with the staff subject',
    (select t.ticket_type || '/' || pg_temp.ppl(w.id, 'owner') || '/' || w.title
       from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id join public.ops_work_tickets t on t.card_id = w.id
      where l.kind = 'support_conversation' and l.target_id = v_st),
    'task/' || pg_temp.email('sth') || ',' || pg_temp.email('tao') || '/Internal: Check the refund rule before Friday (Conversation ' || (select ticket_number from public.support_tickets where id = v_st) || ')');
  perform pg_temp.chk('T-BACKFILL', 'its watcher is not an owner',
    (select (not (public.ops_card_people(w.id, 'watcher') && public.ops_card_people(w.id, 'owner')) and cardinality(public.ops_card_people(w.id, 'watcher')) = 1)::text
       from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id where l.kind = 'support_conversation' and l.target_id = v_st), 'true');
  perform pg_temp.keep('INT', (select l.card_id from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st));
end;
$t$;

-- ───────────────────────────── T-LIST / T-RLS ─────────────────────────────
do $t$
declare j jsonb; v text; r jsonb;
begin
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'Support staff read the panel', (j->>'support'), 'true');
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = pg_temp.id('ST');
  perform pg_temp.chk('T-LIST', 'a host request shows the host''s last message to Support staff', r->'last_message'->>'text', 'One more thing.');
  perform pg_temp.chk('T-LIST', 'waiting on us after the host wrote', r->>'waiting', 'us');
  perform pg_temp.chk('T-LIST', 'brand shown', r->>'brand_name', 'Harmattan Club T4677');
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = pg_temp.id('APP');
  perform pg_temp.chk('T-LIST', 'an app request shows From the app with its seen count', (r->>'source') || '/' || (r->>'seen_count'), 'app/2');
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = pg_temp.id('INT');
  perform pg_temp.chk('T-LIST', 'an internal request is internal and waiting on us', (r->>'source') || '/' || (r->>'waiting'), 'internal/us');
  perform pg_temp.chk('T-LIST', 'open count matches the rows', (j->'counts'->>'open'), jsonb_array_length(j->'rows')::text);
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''app'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'the From the app filter shows app requests only',
    (select bool_and(x->>'source' = 'app')::text from jsonb_array_elements(j->'rows') x), 'true');
  j := pg_temp.person('sth', 'select public.issue_4677_requests(''mine'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'Mine shows requests the caller owns',
    (select (count(*) > 0 and bool_and(exists (select 1 from jsonb_array_elements(x->'owners') o where o->>'email' = pg_temp.email('sth'))))::text from jsonb_array_elements(j->'rows') x), 'true');
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''closed'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'Closed shows the closed request', (select count(*)::text from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = pg_temp.id('REQ')), '1');
  -- A Work board user who is not Support staff: rows, no host words.
  j := pg_temp.person('ray', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'a Work board user reads the rows', (jsonb_array_length(j->'rows') > 0)::text, 'true');
  perform pg_temp.chk('T-LIST', 'without host names or messages',
    (select count(*)::text from jsonb_array_elements(j->'rows') x where x->'last_message' <> 'null'::jsonb or x->'host_name' <> 'null'::jsonb), '0');
  v := pg_temp.person('tao', 'select public.issue_4677_requests(''everything'')::text');
  perform pg_temp.lk('T-LIST', 'an unknown filter is refused', v, 'ERR:22023:invalid_query:%');
  -- T-RLS: a host is refused and reads nothing directly.
  v := pg_temp.person('cus', 'select public.issue_4677_requests(''open'')::text');
  perform pg_temp.lk('T-RLS', 'a host cannot read the Support panel', v, 'ERR:42501:forbidden:%');
  v := pg_temp.person('cus', 'select count(*)::text from public.ops_work_cards');
  perform pg_temp.lk('T-RLS', 'a host reads no request cards', v, 'ERR:42501:%');
  v := pg_temp.person('cus', 'select count(*)::text from public.ops_app_error_reports');
  perform pg_temp.lk('T-RLS', 'a host reads no report rows', v, 'ERR:42501:%');
  v := pg_temp.person('cus', 'select count(*)::text from public.ops_app_error_hits');
  perform pg_temp.lk('T-RLS', 'a host reads no hit rows', v, 'ERR:42501:%');
  v := pg_temp.person('cus', 'select count(*)::text from public.ops_request_settings');
  perform pg_temp.lk('T-RLS', 'a host reads no settings', v, 'ERR:42501:%');
  v := pg_temp.person('ray', 'select count(*)::text from public.ops_app_error_hits');
  perform pg_temp.lk('T-RLS', 'a teammate reads no hit rows directly either', v, 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── T-NEWREQ ─────────────────────────────
do $t$
declare j jsonb; v text; v_req jsonb; v_card uuid; v_st uuid;
begin
  v_req := jsonb_build_object('title', 'Your Dec 13 draft needs a payout account', 'message', 'Hi, your event needs a payout account before you can sell tickets.',
    'user_id', pg_temp.uid('cus2'), 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun')));
  j := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-newreq-0001'))::jsonb;
  perform pg_temp.chk('T-NEWREQ', 'Message a host: added', j->>'status', 'added');
  v_card := (j->'card'->>'id')::uuid; v_st := (j->>'support_ticket_id')::uuid;
  perform pg_temp.chk('T-NEWREQ', 'the conversation is the host''s, person visibility, from staff',
    (select st.requester_user_id = pg_temp.uid('cus2') and st.visibility = 'person' and st.origin = 'staff' from public.support_tickets st where st.id = v_st)::text, 'true');
  perform pg_temp.chk('T-NEWREQ', 'the host reads the first message',
    (select count(*)::text from public.messages m join public.support_tickets st on st.conversation_id = m.conversation_id
      where st.id = v_st and not m.is_internal and m.content like 'Hi, your event%'), '1');
  perform pg_temp.chk('T-NEWREQ', 'one linked request card, owner and watcher as picked',
    (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st) || '/' ||
    array_to_string(public.ops_card_people(v_card, 'owner'), ',') || '/' || array_to_string(public.ops_card_people(v_card, 'watcher'), ','),
    '1/' || pg_temp.email('tao') || '/' || pg_temp.email('kun'));
  -- Walkthrough: Mingla wrote first, so it waits on the host; the typed title stays when the host answers.
  perform pg_temp.chk('T-NEWREQ', 'Message a host starts Waiting on host (In progress), the answer says so',
    (select status from public.ops_work_cards where id = v_card) || '/' || (j->'card'->>'status'), 'doing/doing');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('cus2'), false, 'Which account should I use?');
  perform pg_temp.chk('T-NEWREQ', 'the host answers: Waiting on us, the typed title kept',
    (select status || '/' || title from public.ops_work_cards where id = v_card), 'todo/Your Dec 13 draft needs a payout account');
  j := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-newreq-0001'))::jsonb;
  perform pg_temp.chk('T-NEWREQ', 'the same request key replays, nothing new', (j->>'replayed') || '/' || (j->'card'->>'id'), 'true/' || v_card);
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-LIST', 'a request Mingla started is source staff (never "Host wrote in"), with the host''s name for Support',
    (select (x->>'source') || '/' || ((x->>'host_name') is not null)::text from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'staff/false');
  v := pg_temp.person('ray', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-newreq-0002'));
  perform pg_temp.lk('T-NEWREQ', 'a Work board user who is not Support staff cannot message hosts', v, 'ERR:42501:support_required:%');
  v := pg_temp.person('cus', format('select public.issue_4677_request_create(%L::jsonb, %L)::text', v_req, 'T4677-newreq-0003'));
  perform pg_temp.lk('T-NEWREQ', 'a host cannot', v, 'ERR:42501:forbidden:%');
  -- A refused card rolls the conversation back.
  v := pg_temp.person('tao', format('select public.issue_4677_request_create(%L::jsonb, %L)::text',
    v_req || jsonb_build_object('title', 'Second payout nudge', 'watchers', jsonb_build_array()), 'T4677-newreq-0004'));
  perform pg_temp.lk('T-NEWREQ', 'a card the server refuses is refused whole', v, 'ERR:22023:invalid_request:%');
  perform pg_temp.chk('T-NEWREQ', 'and leaves no conversation behind',
    (select count(*)::text from public.support_tickets where subject = 'Second payout nudge'), '0');
end;
$t$;


-- ───────────────────────────── T-GUARD ─────────────────────────────
do $t$
declare v text; v_card uuid; v_agent_card uuid; v_rev bigint; v_booking uuid; j jsonb;
begin
  -- A person's add_work: an ordinary card, in To do.
  v := pg_temp.person('kun', format('select public.ops_work_add(%L::jsonb, %L)::text',
    jsonb_build_array(jsonb_build_object('title', 'T4677 guard ordinary card', 'instructions', 'Post the launch video for the guard check.',
      'done_means', 'The video is posted.', 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun')),
      'due_on', (current_date + 5)::text)), 'T4677-guard-0001'));
  perform pg_temp.lk('T-GUARD', 'add_work by a person still adds an ordinary card', v, '%"added": 1%');
  select id into v_card from public.ops_work_cards where title = 'T4677 guard ordinary card';
  perform pg_temp.chk('T-GUARD', 'it is a task in To do (its column is the To do group)',
    (select w.kind || '/' || w.status || '/' || s.grp from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id where w.id = v_card), 'task/todo/todo');
  perform pg_temp.chk('T-GUARD', 'an ordinary card has no ticket object',
    (select (public.ops_card_json(w, current_date) ? 'ticket')::text from public.ops_work_cards w where w.id = v_card), 'false');
  -- The connector's agent path: add_work and update_work.
  v := pg_temp.agent('tao', format('select public.ops_work_add(%L::jsonb, %L)::text',
    jsonb_build_array(jsonb_build_object('title', 'T4677 guard agent card', 'instructions', 'An agent adds this through add_work.',
      'done_means', 'The agent card exists.', 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun')),
      'due_on', (current_date + 6)::text)), 'T4677-guard-0002'));
  perform pg_temp.lk('T-GUARD', 'add_work by an agent still adds a card', v, '%"added": 1%');
  select id, revision into v_agent_card, v_rev from public.ops_work_cards where title = 'T4677 guard agent card';
  perform pg_temp.chk('T-GUARD', 'made by the agent, in To do', (select created_via || '/' || status from public.ops_work_cards where id = v_agent_card), 'claude/todo');
  v := pg_temp.agent('tao', format('select public.ops_work_update(%L, %L::jsonb, %s)::text', v_agent_card,
    jsonb_build_object('title', 'T4677 guard agent card renamed'), v_rev));
  perform pg_temp.chk('T-GUARD', 'update_work by an agent still changes the card', (select title from public.ops_work_cards where id = v_agent_card), 'T4677 guard agent card renamed');
  v := pg_temp.agent('tao', format('select public.ops_work_add(%L::jsonb, %L)::text',
    jsonb_build_array(jsonb_build_object('title', 'T4677 guard agent ticket', 'instructions', 'An agent should never make a ticket.',
      'done_means', 'Never made.', 'kind', 'ticket', 'owners', jsonb_build_array(pg_temp.email('tao')), 'watchers', jsonb_build_array(pg_temp.email('kun')),
      'due_on', (current_date + 6)::text)), 'T4677-guard-0003'));
  perform pg_temp.lk('T-GUARD', 'add_work still refuses kind ticket', v, '%Tickets are made with Create ticket in Admin.%');
  -- [TEST-MOD #4847] M28 reverses M6 (Q4): a booked demo makes the "Confirm new demo" Work card
  -- again (one task, two places: the board and the host card), so the guard now wants exactly one
  -- demo_booked card. It must still never list as a request (checked below).
  insert into public.book_call_leads(booking_key,audience,name,email,venue,icp,social_platform,social_handle,social_url,call_at,booker_time_zone,meet_url,phone_e164,scheduler_key)
  values('gcal:issue-4677-guard','host','Ada Host','ada4677@example.com','Ada Hall','events','instagram','@adahall','https://instagram.com/adahall',now()+interval '30 hours','Africa/Lagos','https://meet.google.com/abc-defg-hij','+2348012345678','host-demo') returning id into v_booking;
  j := public.booking_lifecycle_start('gcal:issue-4677-guard');
  perform pg_temp.chk('T-GUARD', 'the demo booking makes one demo_booked task card (#4847 M28)',
    (select count(*)::text from public.ops_work_cards where auto_key = 'demo_booked:' || v_booking and kind = 'task'), '1');
  -- None of these is a request.
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-GUARD', 'ordinary, agent and demo cards never list as requests',
    (select count(*)::text from jsonb_array_elements(j->'rows') x
      where (x->>'card_id')::uuid in (v_card, v_agent_card, (select id from public.ops_work_cards where auto_key = 'demo_booked:' || v_booking))), '0');
  perform pg_temp.chk('T-GUARD', 'a ticket that is not from the app carries no app_error object',
    (select (public.ops_ticket_json(pg_temp.id('REQ')) ? 'app_error')::text), 'false');
end;
$t$;

-- ───────────────────────────── T-PEOPLE ─────────────────────────────
do $t$
declare j jsonb; v_card uuid; v_st uuid; v text; r jsonb;
begin
  -- (a fresh day for the reporters below: the 5-new-a-day cap is T-CAPS's)
  update public.ops_app_error_hits set created_at = created_at - interval '25 hours' where user_id in (pg_temp.uid('ray'), pg_temp.uid('cus2'));
  -- 1. Seth leaves the team: Taofeek owns it alone; a teammate watches.
  update public.admin_users set status = 'revoked' where email = 'seth.t4677@test.local';
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_one_owner', 'code', 'one_owner'));
  v_card := (select card_id from public.ops_app_error_reports where fingerprint = 'host:people_one_owner:one_owner');
  perform pg_temp.chk('T-PEOPLE', 'one listed owner gone: the other owns it, a teammate watches',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'), pg_temp.email('tao') || '/' || pg_temp.email('kun'));
  -- 2. No admins at all: the listed owner on the team owns it, a teammate watches.
  update public.admin_users set status = 'revoked' where status = 'active';
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_no_admins', 'code', 'no_admins'));
  perform pg_temp.chk('T-PEOPLE', 'no admins: a request is still made', j::text, '{"ok": true, "request": true}');
  v_card := (select card_id from public.ops_app_error_reports where fingerprint = 'host:people_no_admins:no_admins');
  perform pg_temp.chk('T-PEOPLE', 'no admins: Taofeek owns it, Ray (the team) watches',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'), pg_temp.email('tao') || '/' || pg_temp.email('ray'));
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'account', 'Login again', 'Still cannot sign in'));
  perform pg_temp.chk('T-PEOPLE', 'no admins: a host conversation opens its request, owner and watcher differ',
    (select (pg_temp.ppl(l.card_id, 'owner') || '/' || pg_temp.ppl(l.card_id, 'watcher')) from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st),
    pg_temp.email('tao') || '/' || pg_temp.email('ray'));
  -- 3. Only Seth and Taofeek are active: #4571 needs a watcher who is not an owner, so Taofeek watches.
  update public.admin_users set status = 'active' where email = 'seth.t4677@test.local';
  update public.admin_team_members set status = 'revoked' where email = 'ray.t4677@test.local';
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'people_two_people', 'code', 'two_people'));
  v_card := (select card_id from public.ops_app_error_reports where fingerprint = 'host:people_two_people:two_people');
  perform pg_temp.chk('T-PEOPLE', 'only the two owners active: Seth owns, Taofeek watches',
    pg_temp.ppl(v_card, 'owner') || '/' || pg_temp.ppl(v_card, 'watcher'), pg_temp.email('sth') || '/' || pg_temp.email('tao'));
  update public.admin_users set status = 'active' where email = 'kunle.t4677@test.local';
  update public.admin_team_members set status = 'active' where email = 'ray.t4677@test.local';
  -- 4. No settings row: no owner, so no card; the error and a host conversation are listed unowned, never dropped.
  delete from public.ops_request_settings;
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_no_settings', 'code', 'no_settings'));
  perform pg_temp.chk('T-PEOPLE', 'no settings row: the report is kept without a card', j::text, '{"ok": true, "request": false}');
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'account', 'Login', 'Cannot sign in'));
  perform pg_temp.chk('T-PEOPLE', 'no settings row: the host still writes in', v, v_st::text);
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st;
  perform pg_temp.chk('T-PEOPLE', 'no settings row: the conversation is in Open, unowned', (r->>'unowned') || '/' || coalesce(r->>'card_id', 'none'), 'true/none');
  select x into r from jsonb_array_elements(j->'rows') x where x->>'source' = 'app' and (x->>'unowned')::boolean and x->>'title' = 'From the app: A Host app screen showed an error';
  perform pg_temp.chk('T-PEOPLE', 'no settings row: the app error is in Open and From the app, unowned', (r->>'seen_count') || '/' || coalesce(r->>'card_id', 'none'), '1/none');
  -- Owners listed again: the next report and the next host message make their requests.
  insert into public.ops_request_settings (id, owner_emails) values (true, array['seth.t4677@test.local', 'taofeek.t4677@test.local']);
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'people_no_settings', 'code', 'no_settings'));
  perform pg_temp.chk('T-PEOPLE', 'owners back: the next report opens the request', j::text, '{"ok": true, "request": true}');
  insert into public.messages (conversation_id, sender_id, content, message_type)
  select conversation_id, pg_temp.uid('cus2'), 'Hello?', 'text' from public.support_tickets where id = v_st;
  perform pg_temp.chk('T-PEOPLE', 'owners back: the next host message opens its request, owned by Seth and Taofeek',
    (select pg_temp.ppl(l.card_id, 'owner') from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st),
    pg_temp.email('sth') || ',' || pg_temp.email('tao'));
end;
$t$;

-- ───────────────────────────── T-UNOWNED ─────────────────────────────
do $t$
declare j jsonb; v text; v_st uuid; r jsonb; v_conv uuid;
begin
  -- Neither listed owner is on the team (only Kunle is): no card; the conversation is still listed.
  update public.admin_team_members set status = 'revoked' where status = 'active';
  update public.admin_users set status = 'revoked' where email = 'seth.t4677@test.local';
  delete from public.support_staff where user_id = pg_temp.uid('tao');
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'events', 'Door list', 'Where is my door list?'));
  perform pg_temp.chk('T-UNOWNED', 'no owner on the team: the host still writes in', v, v_st::text);
  perform pg_temp.chk('T-UNOWNED', 'no card could be owned', (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '0');
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st;
  perform pg_temp.chk('T-UNOWNED', 'it is listed in Open, unowned, as a host request waiting on us, with no card',
    (r->>'unowned') || '/' || (r->>'source') || '/' || (r->>'waiting') || '/' || coalesce(r->>'card_id', 'none'), 'true/host/us/none');
  perform pg_temp.chk('T-UNOWNED', 'its title is the host''s own subject, as a carded request''s would be', r->>'title', 'Door list');
  perform pg_temp.chk('T-UNOWNED', 'Support reads the host''s last message on it', r->'last_message'->>'text', 'Where is my door list?');
  perform pg_temp.chk('T-UNOWNED', 'it counts in Open and Waiting on us',
    (select (j->'counts'->>'open')::int = jsonb_array_length(j->'rows') and (j->'counts'->>'us')::int >= 1)::text, 'true');
  -- The owners are back; the host writes again: the request is made and the unowned row goes.
  update public.admin_team_members set status = 'active' where email in ('taofeek.t4677@test.local', 'ray.t4677@test.local');
  update public.admin_users set status = 'active' where email = 'seth.t4677@test.local';
  insert into public.support_staff (user_id, enabled, available, role) values (pg_temp.uid('tao'), true, true, 'staff');
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  insert into public.messages (conversation_id, sender_id, content, message_type) values (v_conv, pg_temp.uid('cus'), 'Hello again?', 'text');
  perform pg_temp.chk('T-UNOWNED', 'once an owner is back, the next host message makes its request',
    (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '1');
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-UNOWNED', 'and it is listed once, with its card',
    (select count(*)::text || '/' || bool_and(x->>'card_id' is not null)::text from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st), '1/true');
  -- A request closed in Work never comes back as an unowned row.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now(), closed_by = 'kunle.t4677@test.local', close_kind = 'done'
   where id = (select card_id from public.ops_work_links where kind = 'support_conversation' and target_id = v_st);
  perform set_config('ops.review_confirmed', '', true);
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-UNOWNED', 'a closed request is not listed again as unowned',
    (select count(*)::text from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st), '0');
end;
$t$;

-- ───────────────────────────── T-CAPS ─────────────────────────────
do $t$
declare j jsonb; i integer; v_ok integer := 0; v_card uuid; v_n bigint;
begin
  -- Who may report: Host brand members and the team only.
  j := pg_temp.report('exp', jsonb_build_object('surface', 'host', 'screen', 'home', 'code', 'explorer_try'));
  perform pg_temp.chk('T-CAPS', 'an Explorer-only account is not allowed, nothing kept',
    j::text || '/' || (select count(*)::text from public.ops_app_error_reports where fingerprint = 'host:home:explorer_try'), '{"ok": false, "reason": "not_allowed"}/0');
  -- 5 NEW errors per user per day (earlier reports are a day old here).
  update public.ops_app_error_hits set created_at = created_at - interval '25 hours' where user_id = pg_temp.uid('cus2');
  for i in 1..8 loop
    j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_' || i));
    if j->>'ok' = 'true' then v_ok := v_ok + 1; end if;
  end loop;
  perform pg_temp.chk('T-CAPS', 'only 5 new errors a day from one user', v_ok::text, '5');
  perform pg_temp.chk('T-CAPS', 'the refused ones left no report rows or cards',
    (select count(*)::text from public.ops_app_error_reports where fingerprint like 'host:caps:%'), '5');
  j := pg_temp.report('cus2', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_1'));
  perform pg_temp.chk('T-CAPS', 'an error already open still counts (not new)', j::text, '{"ok": true, "request": true}');
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_8'));
  perform pg_temp.chk('T-CAPS', 'the day cap is per user', j->>'ok', 'true');
  -- 200 reports per screen per hour from everyone together, whatever the code.
  v_n := (select count(*) from public.ops_app_error_hits where group_key = 'host:caps' and created_at > now() - interval '1 hour');
  insert into public.ops_app_error_hits (fingerprint, user_id, created_at)
  select 'host:caps:new_1', gen_random_uuid(), now() - interval '5 minutes' from generate_series(1, 199 - v_n);
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_3'));
  perform pg_temp.chk('T-CAPS', 'the 200th report of one screen in an hour counts', j->>'ok', 'true');
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_1'));
  perform pg_temp.chk('T-CAPS', 'the 201st is rate_limited, whatever its code', j::text, '{"ok": false, "reason": "rate_limited"}');
  -- Notices: at opening and at 10 sightings, never on every report.
  delete from public.ops_app_error_hits where group_key = 'host:caps' and user_id not in (select id from tx_people);
  v_card := (select card_id from public.ops_app_error_groups where group_key = 'host:caps');
  update public.ops_work_cards set created_at = now() - interval '1 day' where id = v_card;
  v_n := (select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card));
  update public.ops_app_error_groups set seen_count = 8 where group_key = 'host:caps';
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_2'));
  perform pg_temp.chk('T-CAPS', 'the 9th sighting tells nobody',
    ((select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card)) - v_n)::text, '0');
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_2'));
  perform pg_temp.chk('T-CAPS', 'the 10th sighting of the screen (any code) tells the owners and watcher once',
    ((select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card)) - v_n)::text, '3');
  perform pg_temp.chk('T-CAPS', 'the 10th sighting is recorded on the card',
    (select count(*)::text from public.ops_work_events where card_id = v_card and body = 'Seen 10 times in the Host app.'), '1');
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'caps', 'code', 'new_2'));
  perform pg_temp.chk('T-CAPS', 'the 11th tells nobody',
    ((select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card)) - v_n)::text, '3');
end;
$t$;

-- ───────────────────────────── T-TITLE ─────────────────────────────
do $t$
declare j jsonb; v_card uuid;
begin
  update public.ops_app_error_hits set created_at = created_at - interval '25 hours' where user_id = pg_temp.uid('ray');
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'zz_unknown_screen', 'code', 'pg_p0001'));
  v_card := (select card_id from public.ops_app_error_groups where group_key = 'host:zz_unknown_screen');
  perform pg_temp.lk('T-TITLE', 'unknown screen: a fixed plain title',
    (select title from public.ops_work_cards where id = v_card), 'From the app: A Host app screen showed an error%');
  perform pg_temp.chk('T-TITLE', 'no caller token in the title or instructions',
    (select (title || instructions ~* '(p0001|zz_unknown|unknown screen|pg )')::text from public.ops_work_cards where id = v_card), 'false');
  perform pg_temp.chk('T-TITLE', 'the code and screen are metadata in the From the app box',
    (select (public.ops_ticket_json(v_card)->'app_error'->>'code') || '/' || (public.ops_ticket_json(v_card)->'app_error'->>'screen') || '/'
            || coalesce(public.ops_ticket_json(v_card)->'app_error'->>'screen_label', 'none')), 'pg_p0001/zz_unknown_screen/none');
  -- The live demo screen: the plain screen phrase, whatever the code.
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'event_dates_load', 'code', 'unrecognised_error'));
  perform pg_temp.chk('T-TITLE', 'a known screen reads in plain words, whatever its code',
    (select w.title from public.ops_work_cards w join public.ops_app_error_groups g on g.card_id = w.id where g.group_key = 'host:event_dates_load'),
    'From the app: Event dates couldn''t load');
  j := pg_temp.report('ray', jsonb_build_object('surface', 'host', 'screen', 'zz_other_screen', 'code', 'pg_23505'));
  perform pg_temp.chk('T-TITLE', 'a second unknown screen keeps the plain title, told apart by a number, never a ref',
    (select (w.title ~ '^From the app: A Host app screen showed an error \([0-9]+\)$' and w.title !~ 'ref') from public.ops_work_cards w join public.ops_app_error_groups g on g.card_id = w.id
      where g.group_key = 'host:zz_other_screen')::text, 'true');
  perform pg_temp.chk('T-TITLE', 'no app error title carries a ref',
    (select count(*)::text from public.ops_work_cards w join public.ops_work_tickets t on t.card_id = w.id where t.created_from = 'app_error' and w.title ~ '\(ref '), '0');
end;
$t$;

-- ───────────────────────────── T-DEFAULTS ─────────────────────────────
do $t$
declare j jsonb; v text;
begin
  -- The guess: plain prefix, active only.
  perform pg_temp.chk('T-DEFAULTS', 'the seed guess finds Seth and Taofeek by prefix',
    array_to_string(public.issue_4677_default_owner_guess(array['seth', 'taofeek']), ','), 'seth.t4677@test.local,taofeek.t4677@test.local');
  insert into public.admin_team_members (email, role, status, accepted_at) values ('taofeekobafemibabatunde@t4677.test', 'growth', 'active', now());
  update public.admin_team_members set status = 'revoked' where email = 'taofeek.t4677@test.local';
  perform pg_temp.chk('T-DEFAULTS', 'a full-name address (taofeekobafemibabatunde@) matches the plain prefix',
    array_to_string(public.issue_4677_default_owner_guess(array['seth', 'taofeek']), ','), 'seth.t4677@test.local,taofeekobafemibabatunde@t4677.test');
  update public.admin_team_members set status = 'invited', accepted_at = null where email = 'taofeekobafemibabatunde@t4677.test';
  perform pg_temp.chk('T-DEFAULTS', 'an invited (not active) person never counts',
    array_to_string(public.issue_4677_default_owner_guess(array['seth', 'taofeek']), ','), 'seth.t4677@test.local');
  update public.admin_team_members set status = 'revoked' where email = 'taofeekobafemibabatunde@t4677.test';
  perform pg_temp.chk('T-DEFAULTS', 'a removed person never counts',
    array_to_string(public.issue_4677_default_owner_guess(array['seth', 'taofeek']), ','), 'seth.t4677@test.local');
  update public.admin_team_members set status = 'active' where email = 'taofeek.t4677@test.local';
  insert into public.admin_team_members (email, role, status, accepted_at) values ('taofeekobafemibabatunde@t4677.test', 'growth', 'active', now())
    on conflict do nothing;
  update public.admin_team_members set status = 'active', accepted_at = now() where email = 'taofeekobafemibabatunde@t4677.test';
  perform pg_temp.chk('T-DEFAULTS', 'two active matches: the one with a separator after the name wins, listed once',
    array_to_string(public.issue_4677_default_owner_guess(array['seth', 'taofeek', 'Seth', '', 'x;drop']), ','), 'seth.t4677@test.local,taofeek.t4677@test.local');
  update public.admin_team_members set status = 'revoked' where email = 'taofeekobafemibabatunde@t4677.test';
  perform pg_temp.chk('T-DEFAULTS', 'the guess is not callable by a signed-in person',
    (select has_function_privilege('authenticated', 'public.issue_4677_default_owner_guess(text[])', 'execute')::text), 'false');

  -- The panel says who owns new requests, and who may change it.
  j := pg_temp.person('sth', $q$select public.issue_4677_requests('open')::text$q$)::jsonb;
  perform pg_temp.chk('T-DEFAULTS', 'the panel lists the two default owners',
    (select string_agg(x->>'email', ',' order by o) from jsonb_array_elements(j->'default_owners') with ordinality e(x, o)), 'seth.t4677@test.local,taofeek.t4677@test.local');
  perform pg_temp.chk('T-DEFAULTS', 'an admin may set them', j->>'can_set_default_owners', 'true');
  j := pg_temp.person('tao', $q$select public.issue_4677_requests('open')::text$q$)::jsonb;
  perform pg_temp.chk('T-DEFAULTS', 'Support staff who are not admins may not', j->>'can_set_default_owners', 'false');
  j := pg_temp.person('ray', $q$select public.issue_4677_requests('open')::text$q$)::jsonb;
  perform pg_temp.chk('T-DEFAULTS', 'a Work board user who is not an admin may not', j->>'can_set_default_owners', 'false');
  update public.admin_team_members set status = 'revoked' where email = 'taofeek.t4677@test.local';
  j := pg_temp.person('sth', $q$select public.issue_4677_requests('open')::text$q$)::jsonb;
  perform pg_temp.chk('T-DEFAULTS', 'an inactive default owner drops out: one left (the warning state)',
    (select string_agg(x->>'email', ',') from jsonb_array_elements(j->'default_owners') x), 'seth.t4677@test.local');
  update public.admin_team_members set status = 'active' where email = 'taofeek.t4677@test.local';

  -- Setting them: admins only, in person.
  perform pg_temp.lk('T-DEFAULTS', 'Support staff (not admin) are refused',
    pg_temp.person('tao', $q$select public.issue_4677_default_owners_set(array['taofeek.t4677@test.local'])::text$q$), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('T-DEFAULTS', 'a Work board user is refused',
    pg_temp.person('ray', $q$select public.issue_4677_default_owners_set(array['ray.t4677@test.local'])::text$q$), 'ERR:42501:forbidden:%');
  perform pg_temp.lk('T-DEFAULTS', 'a host is refused',
    pg_temp.person('cus', $q$select public.issue_4677_default_owners_set(array['cus.t4677@test.local'])::text$q$), 'ERR:42501:%');
  perform pg_temp.lk('T-DEFAULTS', 'an admin through an agent key is refused',
    pg_temp.agent('sth', $q$select public.issue_4677_default_owners_set(array['seth.t4677@test.local'])::text$q$), 'ERR:42501:forbidden:%');
  perform pg_temp.chk('T-DEFAULTS', 'anon cannot run it',
    (select has_function_privilege('anon', 'public.issue_4677_default_owners_set(text[])', 'execute')::text), 'false');
  perform pg_temp.chk('T-DEFAULTS', 'nothing changed after the refusals',
    (select array_to_string(owner_emails, ',') from public.ops_request_settings where id), 'seth.t4677@test.local,taofeek.t4677@test.local');
  perform pg_temp.lk('T-DEFAULTS', 'an empty list is refused',
    pg_temp.person('sth', $q$select public.issue_4677_default_owners_set(array[]::text[])::text$q$), 'ERR:22023:invalid_setting: Pick at least one%');
  update public.admin_team_members set status = 'revoked' where email = 'ray.t4677@test.local';
  perform pg_temp.lk('T-DEFAULTS', 'an inactive person is refused',
    pg_temp.person('sth', $q$select public.issue_4677_default_owners_set(array['seth.t4677@test.local', 'ray.t4677@test.local'])::text$q$), 'ERR:22023:invalid_setting: ray.t4677@test.local is not an active teammate.%');
  update public.admin_team_members set status = 'active' where email = 'ray.t4677@test.local';
  v := pg_temp.person('sth', $q$select public.issue_4677_default_owners_set(array[' Kunle.T4677@test.local ', 'seth.t4677@test.local', 'kunle.t4677@test.local'])::text$q$);
  perform pg_temp.chk('T-DEFAULTS', 'an admin sets them: trimmed, lower-cased, each once, order kept',
    (select string_agg(x->>'email', ',' order by o) from jsonb_array_elements(v::jsonb->'default_owners') with ordinality e(x, o)), 'kunle.t4677@test.local,seth.t4677@test.local');
  perform pg_temp.chk('T-DEFAULTS', 'stored with who changed it',
    (select array_to_string(owner_emails, ',') || '/' || updated_by from public.ops_request_settings where id), 'kunle.t4677@test.local,seth.t4677@test.local/seth.t4677@test.local');
  perform pg_temp.chk('T-DEFAULTS', 'the change is logged',
    (select count(*)::text from public.ops_agent_log where action = 'setting_changed' and detail->>'key' = 'request_owners'), '1');
  update public.ops_request_settings set owner_emails = array['seth.t4677@test.local', 'taofeek.t4677@test.local'] where id;
end;
$t$;

-- ───────────────────────────── T-TITLE-MSG ─────────────────────────────
do $t$
declare v text; v_st uuid; v_card uuid; v_conv uuid; v_n integer; v_long text; v_st9 uuid; v_conv9 uuid;
begin
  -- The derivation.
  perform pg_temp.chk('T-TITLE-MSG', 'first line, trimmed', public.issue_4677_message_title(E'  Payout still pending  \nSecond line'), 'Payout still pending');
  perform pg_temp.chk('T-TITLE-MSG', 'links removed, spaces collapsed', public.issue_4677_message_title('Check https://usemingla.com/e/abc?x=1 and www.example.com/p now'), 'Check and now');
  perform pg_temp.chk('T-TITLE-MSG', 'a first line that is only a link is skipped', public.issue_4677_message_title(E'https://usemingla.com/e/abc\r\n\r\n  Tickets are not showing'), 'Tickets are not showing');
  v_long := repeat('word ', 30);
  perform pg_temp.chk('T-TITLE-MSG', 'long: 79 characters and an ellipsis (80 in all)',
    char_length(public.issue_4677_message_title(v_long))::text || '/' || right(public.issue_4677_message_title(v_long), 1), '80/…');
  perform pg_temp.chk('T-TITLE-MSG', 'long: no space before the ellipsis', (public.issue_4677_message_title(v_long) like '% …')::text, 'false');
  perform pg_temp.chk('T-TITLE-MSG', 'exactly 80 is kept whole', public.issue_4677_message_title(repeat('a', 80)), repeat('a', 80));
  perform pg_temp.chk('T-TITLE-MSG', 'empty: null (the caller falls back)', coalesce(public.issue_4677_message_title(''), 'null') || '/' || coalesce(public.issue_4677_message_title(null), 'null')
    || '/' || coalesce(public.issue_4677_message_title(E'  \n https://a.b/c  '), 'null') || '/' || coalesce(public.issue_4677_message_title('ok'), 'null'), 'null/null/null/null');
  perform pg_temp.chk('T-TITLE-MSG', 'a control character is a space, never a broken title', public.issue_4677_message_title(E'Door\tlist\u0007 please'), 'Door list please');

  -- The fallback: a first message with no usable words.
  insert into public.profiles (id, display_name) values (pg_temp.uid('cus'), 'Bisi Martins') on conflict (id) do update set display_name = excluded.display_name;
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
    v_st, 'host', 'events', 'Link', 'https://usemingla.com/e/harmattan/dec-13', '{}', '{}', pg_temp.id('BRAND')));
  perform pg_temp.chk('T-TITLE-MSG', 'the host writes in with only a link', v, v_st::text);
  if v is distinct from v_st::text then raise exception 'T-TITLE-MSG setup: %', v; end if;
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  perform pg_temp.chk('T-TITLE-MSG', 'only a link: Message from {first name} ({brand})', (select title from public.ops_work_cards where id = v_card), 'Message from Bisi (Harmattan Club T4677)');
  delete from public.profiles where id = pg_temp.uid('cus2');
  v_st9 := gen_random_uuid(); v_conv9 := gen_random_uuid();
  insert into public.conversations (id, type, linked_entity_type, name, created_by) values (v_conv9, 'group', 'support', 'No name', pg_temp.uid('cus2'));
  insert into public.support_tickets (id, requester_user_id, requester_segment, subject, status, conversation_id, origin, visibility, created_by, last_sender_kind)
  values (v_st9, pg_temp.uid('cus2'), 'business', 'Help request', 'new', v_conv9, 'customer', 'person', pg_temp.uid('cus2'), 'customer');
  -- (an earlier open "Message from a host" makes this one "Message from a host (Conversation N)")
  perform pg_temp.chk('T-TITLE-MSG', 'no name, no brand, no message yet: Message from a host',
    (select w.title from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id where l.kind = 'support_conversation' and l.target_id = v_st9),
    public.issue_4677_free_title('Message from a host', v_st9));
  insert into public.messages (conversation_id, sender_id, content, message_type) values (v_conv9, pg_temp.uid('cus2'), E'Refunds for the no-name host\nI need help', 'text');
  perform pg_temp.lk('T-TITLE-MSG', 'the first message, when it comes, never goes on the card',
    (select w.title from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id where l.kind = 'support_conversation' and l.target_id = v_st9), 'Message from a host (Conversation %)');
  perform pg_temp.chk('T-TITLE-MSG', 'Support staff read the request by that first message',
    (select x->>'title' from jsonb_array_elements((pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x
      where (x->>'support_ticket_id')::uuid = v_st9), 'Refunds for the no-name host');
  -- A later host message never renames a request that has its title.
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  update public.ops_work_cards set title = 'Bisi: dec 13 link question' where id = v_card;
  insert into public.messages (conversation_id, sender_id, content, message_type) values (v_conv, pg_temp.uid('cus'), 'Is the event live?', 'text');
  perform pg_temp.chk('T-TITLE-MSG', 'a title someone retyped is kept', (select title from public.ops_work_cards where id = v_card), 'Bisi: dec 13 link question');
  -- Backfill: a request made before the walkthrough (old title) takes the first message.
  update public.ops_work_cards set title = format('Host request from Harmattan Club T4677 (Conversation %s)', (select ticket_number from public.support_tickets where id = pg_temp.id('ST')))
   where id = pg_temp.id('REQ');
  v_n := public.issue_4677_request_title_follow(pg_temp.id('ST'));
  perform pg_temp.chk('T-TITLE-MSG', 'backfill: the old automatic title becomes the plain title (even on a closed request)',
    v_n::text || '/' || (select title from public.ops_work_cards where id = pg_temp.id('REQ')), '1/' || public.issue_4677_host_fallback_title(pg_temp.id('ST')));
  perform pg_temp.chk('T-TITLE-MSG', 'backfill is idempotent', public.issue_4677_request_title_follow(pg_temp.id('ST'))::text, '0');
  -- An earlier build stored the host's words on the card: the data step puts the plain title back.
  update public.ops_work_cards set title = 'Bisi asks about the Dec 13 link' where id = v_card;
  update public.ops_work_cards set title = 'Refunds for the no-name host'
   where id = (select l.card_id from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st9);
  v_n := public.issue_4677_request_title_follow(v_st9);
  perform pg_temp.lk('T-TITLE-MSG', 'backfill: a card carrying the host''s first line takes the plain title',
    v_n::text || '/' || (select w.title from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id where l.kind = 'support_conversation' and l.target_id = v_st9),
    '1/Message from a host (Conversation %)');
  perform pg_temp.chk('T-TITLE-MSG', 'a retyped title that is not the first line stays', public.issue_4677_request_title_follow(v_st)::text, '0');
  -- One host writes twice: both get a request; the second is told apart by its number.
  v_st9 := gen_random_uuid();
  perform pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st9, 'host', 'events', 'Hi', 'Hello there'));
  v_st := gen_random_uuid();
  perform pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'events', 'Hi', 'Hello there'));
  perform pg_temp.chk('T-TITLE-MSG', 'same host twice: both requests made, the second with its conversation number',
    (select string_agg(w.title, ' | ' order by w.created_at, w.number) from public.ops_work_links l join public.ops_work_cards w on w.id = l.card_id
      where l.kind = 'support_conversation' and l.target_id in (v_st9, v_st)),
    'Message from Bisi | Message from Bisi (Conversation ' || (select ticket_number from public.support_tickets where id = v_st) || ')');
  -- #4677 retest P4: the panel never shows the clash suffix to a Work-board-only reader.
  perform pg_temp.chk('T-TITLE-MSG', 'a Work-board-only teammate reads both without "(Conversation N)"',
    (select string_agg(x->>'title', ' | ') from jsonb_array_elements((pg_temp.person('ray', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x
      where (x->>'support_ticket_id')::uuid in (v_st9, v_st)), 'Message from Bisi | Message from Bisi');
  perform pg_temp.chk('T-TITLE-MSG', 'Support staff read both by the host''s words',
    (select string_agg(x->>'title', ' | ') from jsonb_array_elements((pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x
      where (x->>'support_ticket_id')::uuid in (v_st9, v_st)), 'Hello there | Hello there');
  -- Internal and staff-started titles stay.
  perform pg_temp.chk('T-TITLE-MSG', 'internal: the staff subject', (select title like 'Internal: Check the refund rule before Friday (Conversation %)' from public.ops_work_cards where id = pg_temp.id('INT'))::text, 'true');
  perform pg_temp.chk('T-TITLE-MSG', 'internal: never retitled', public.issue_4677_request_title_follow(
    (select l.target_id from public.ops_work_links l where l.card_id = pg_temp.id('INT') and l.kind = 'support_conversation'))::text, '0');
end;
$t$;

-- ───────────────────────────── T-SYNC ─────────────────────────────
do $t$
declare v text; j jsonb; v_st uuid; v_card uuid; v_rev bigint; v_alerts bigint; v_bug uuid; v_st2 uuid; v_st3 uuid;
begin
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
    v_st, 'host', 'payouts', 'Sync', 'Where is my Saturday payout?', '{}', '{}', pg_temp.id('BRAND')));
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  perform pg_temp.chk('T-SYNC', 'a new host request: To do, waiting on us',
    (select w.status || '/' || s.name from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id where w.id = v_card), 'todo/To do');

  -- Plain Send: stays Waiting on us (it used to flip to the host on any staff reply).
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('tao'), true, 'Looking now.');
  perform pg_temp.chk('T-SYNC', 'plain Send keeps To do', (select status from public.ops_work_cards where id = v_card), 'todo');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'plain Send keeps Waiting on us in the panel',
    (select x->>'waiting' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'us');

  -- Send and wait: conversation pending, card In progress, panel Waiting on host.
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('tao'), true, 'Can you send your bank name?', array[]::uuid[], false, now() + interval '1 day', 'We will check back.');
  perform pg_temp.chk('T-SYNC', 'Send and wait: conversation pending, card In progress',
    (select st.status || '/' || w.status || '/' || s.name from public.support_tickets st, public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id where st.id = v_st and w.id = v_card), 'pending/doing/In progress');
  perform pg_temp.chk('T-SYNC', 'the move is recorded on the card as Mingla',
    (select count(*)::text from public.ops_work_events where card_id = v_card and action = 'status' and actor_email = 'system@usemingla.com' and body like 'Waiting on host:%'), '1');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''us'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'Waiting on host leaves the Waiting on us filter',
    (select count(*)::text from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), '0');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'the panel says Waiting on host',
    (select x->>'waiting' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'host');

  -- The host writes back: open again, To do.
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('cus'), false, 'GTBank.');
  perform pg_temp.chk('T-SYNC', 'host reply: conversation open, card To do',
    (select st.status || '/' || w.status from public.support_tickets st, public.ops_work_cards w where st.id = v_st and w.id = v_card), 'open/todo');

  -- The board (or the Status picker, same RPC): In progress sets the conversation pending, quietly.
  perform set_config('mingla.support_quiet', '', true);
  select count(*) into v_alerts from public.notification_outbox where category_key like '%support_status_changed';
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('kun', format('select public.ops_work_move(%L::uuid, %L::uuid, %s)::text', v_card, public.ops_status_default('doing'), v_rev));
  perform pg_temp.chk('T-SYNC', 'board move to In progress: conversation pending',
    (select st.status || '/' || w.status from public.support_tickets st, public.ops_work_cards w where st.id = v_st and w.id = v_card), 'pending/doing');
  perform pg_temp.chk('T-SYNC', 'a board move never pushes the host',
    ((select count(*) from public.notification_outbox where category_key like '%support_status_changed') - v_alerts)::text, '0');
  perform pg_temp.chk('T-SYNC', 'and leaves the quiet switch as it found it', coalesce(current_setting('mingla.support_quiet', true), ''), '');
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('kun', format('select public.ops_work_move(%L::uuid, %L::uuid, %s)::text', v_card, public.ops_status_default('todo'), v_rev));
  perform pg_temp.chk('T-SYNC', 'board move back to To do: conversation open',
    (select st.status || '/' || w.status from public.support_tickets st, public.ops_work_cards w where st.id = v_st and w.id = v_card), 'open/todo');

  -- Closed: through the close flow; the panel says Closed; reopen is Waiting on us.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now(), closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''closed'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'Done reads Closed',
    (select x->>'waiting' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'closed');

  -- A bug ticket with two conversations and an internal request are never synced.
  v_st2 := gen_random_uuid(); v_st3 := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st2, 'host', 'payouts', 'Bug a', 'The scanner freezes.'));
  if v is distinct from v_st2::text then raise exception 'T-SYNC setup a: %', v; end if;
  v := pg_temp.as_('cus2', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st3, 'host', 'payouts', 'Bug b', 'Scanner froze again.'));
  if v is distinct from v_st3::text then raise exception 'T-SYNC setup b: %', v; end if;
  select l.card_id into v_bug from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st2;
  insert into public.ops_work_links (card_id, kind, target_id, label, added_by) values (v_bug, 'support_conversation', v_st3, 'Conversation', 'kunle.t4677@test.local');
  update public.support_tickets set status = 'open' where id in (v_st2, v_st3);
  select revision into v_rev from public.ops_work_cards where id = v_bug;
  v := pg_temp.person('kun', format('select public.ops_work_move(%L::uuid, %L::uuid, %s)::text', v_bug, public.ops_status_default('doing'), v_rev));
  perform pg_temp.chk('T-SYNC', 'a ticket with two conversations moves alone',
    (select string_agg(status, ',' order by id) from public.support_tickets where id in (v_st2, v_st3)) || '/' || (select status from public.ops_work_cards where id = v_bug), 'open,open/doing');
  update public.support_tickets set status = 'pending' where id = v_st2;
  perform pg_temp.chk('T-SYNC', 'and one of them waiting does not move it', (select status from public.ops_work_cards where id = v_bug), 'doing');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'a ticket with two conversations in progress is not Waiting on host',
    (select x->>'waiting' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_bug), 'us');
  select revision into v_rev from public.ops_work_cards where id = pg_temp.id('INT');
  v := pg_temp.person('kun', format('select public.ops_work_move(%L::uuid, %L::uuid, %s)::text', pg_temp.id('INT'), public.ops_status_default('doing'), v_rev));
  perform pg_temp.chk('T-SYNC', 'an internal request moves; its conversation stays open',
    (select st.status from public.ops_work_links l join public.support_tickets st on st.id = l.target_id where l.card_id = pg_temp.id('INT') and l.kind = 'support_conversation')
    || '/' || (select status from public.ops_work_cards where id = pg_temp.id('INT')), 'open/doing');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-SYNC', 'internal in progress: waiting us, status doing',
    (select x->>'waiting' || ':' || (x->>'status') from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = pg_temp.id('INT')), 'us:doing');

  -- A conversation already waiting on the host when its request is made starts In progress.
  v_st2 := gen_random_uuid();
  insert into public.conversations (id, type, linked_entity_type, name, created_by) values (v_st2, 'group', 'support', 'Waiting', pg_temp.uid('cus'));
  v_st3 := gen_random_uuid();
  insert into public.support_tickets (id, requester_user_id, requester_segment, subject, status, conversation_id, origin, visibility, created_by, last_sender_kind, brand_id)
  values (v_st3, pg_temp.uid('cus'), 'business', 'Old one', 'pending', v_st2, 'staff', 'person', pg_temp.uid('tao'), 'staff', pg_temp.id('BRAND'));
  v_card := public.issue_4677_request_for_conversation(v_st3, false);
  perform pg_temp.chk('T-SYNC', 'backfill: a pending conversation starts In progress', (select status from public.ops_work_cards where id = v_card), 'doing');
end;
$t$;

-- ───────────────────────────── T-CLAIM / T-ASSIGN / T-TITLE-ROLE ─────────────────────────────
-- Live support (Seth's walkthrough additions 1, 2, 3, 5): Take it, safe
-- takeover, one assignee, "{name} from Mingla joined", the host's words for
-- admins and Support staff only.
do $t$
declare
  v text; j jsonb; r jsonb; v_st uuid; v_card uuid; v_conv uuid; v_state text; v_detail text; v_msgs bigint; v_rev bigint;
  v_kun_email text := pg_temp.email('kun'); v_tao_email text := pg_temp.email('tao'); v_sth_email text := pg_temp.email('sth');
begin
  insert into public.profiles (id, display_name) values (pg_temp.uid('kun'), 'Kunle Adeyemi') on conflict (id) do update set display_name = excluded.display_name;
  update public.support_staff set display_name = 'Taofeek B' where user_id = pg_temp.uid('tao');
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
    v_st, 'host', 'payouts', '', E'Payout to the wrong bank\nPlease help', '{}', '{}', pg_temp.id('BRAND')));
  if v is distinct from v_st::text then raise exception 'T-CLAIM setup: %', v; end if;
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  select conversation_id into v_conv from public.support_tickets where id = v_st;

  -- The queue.
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card;
  perform pg_temp.chk('T-CLAIM', 'a new host request is unclaimed and Take it applies', (r->>'unclaimed') || '/' || (r->>'claimable') || '/' || coalesce(r->>'assignee', 'none'), 'true/true/none');
  perform pg_temp.chk('T-CLAIM', 'unclaimed requests come first in Open',
    (select bool_and(not (x->>'unclaimed')::boolean) from jsonb_array_elements(j->'rows') with ordinality x(x, o)
      where o > (select coalesce(max(o2), 0) from jsonb_array_elements(j->'rows') with ordinality y(y, o2) where (y->>'unclaimed')::boolean))::text
    || '/' || (j->'rows'->0->>'unclaimed'), 'true/true');
  perform pg_temp.chk('T-CLAIM', 'the Unclaimed count matches the unclaimed rows',
    (j->'counts'->>'unclaimed'), (select count(*)::text from jsonb_array_elements(j->'rows') x where (x->>'unclaimed')::boolean));
  perform pg_temp.chk('T-TITLE-ROLE', 'Support staff read the request by the host''s first line', r->>'title', 'Payout to the wrong bank');
  j := pg_temp.person('ray', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-TITLE-ROLE', 'a Work-board-only teammate reads "Message from {first name} ({brand})"',
    (select x->>'title' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'Message from Bisi (Harmattan Club T4677)');
  j := pg_temp.person('sth', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-TITLE-ROLE', 'an admin reads the host''s first line',
    (select x->>'title' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'Payout to the wrong bank');
  v := pg_temp.person('ray', format('select public.ops_work_get(%L::uuid, null)::text', v_card));
  perform pg_temp.chk('T-TITLE-ROLE', 'the Work card itself never carries the host''s words', (v like '%wrong bank%')::text || '/' || (v::jsonb->'card'->>'title'), 'false/Message from Bisi (Harmattan Club T4677)');
  perform pg_temp.chk('T-TITLE-ROLE', 'nor its "New request" notice',
    (select count(*)::text from public.team_mentions n where n.body_excerpt like '%wrong bank%'), '0');

  -- Take it.
  select count(*) into v_msgs from public.messages where conversation_id = v_conv;
  j := public.claim_support_ticket(v_st, pg_temp.uid('kun'), false);
  perform pg_temp.chk('T-CLAIM', 'Take it: claimed', j->>'status', 'claimed');
  perform pg_temp.chk('T-CLAIM', 'the conversation is Kunle''s, open, Kunle a participant',
    (select (assigned_staff_id = pg_temp.uid('kun'))::text || '/' || status from public.support_tickets where id = v_st)
    || '/' || exists (select 1 from public.conversation_participants where conversation_id = v_conv and user_id = pg_temp.uid('kun'))::text, 'true/open/true');
  perform pg_temp.chk('T-CLAIM', 'the host sees "Kunle Adeyemi from Mingla joined" (a system line, no sender)',
    (select string_agg(content || ':' || message_type || ':' || coalesce(sender_id::text, 'none') || ':' || coalesce(is_internal, false)::text, ' | ')
       from public.messages where conversation_id = v_conv and created_at >= now() and message_type = 'system'),
    'Kunle Adeyemi from Mingla joined:system:none:false');
  perform pg_temp.chk('T-CLAIM', 'Take it writes no note', (select count(*)::text from public.messages where conversation_id = v_conv and is_internal), '0');
  perform pg_temp.chk('T-ASSIGN', 'the claimer is an owner beside the default owners', pg_temp.ppl(v_card, 'owner'), v_kun_email || ',' || v_sth_email || ',' || v_tao_email);
  perform pg_temp.chk('T-ASSIGN', 'a watcher is kept who is not an owner', (pg_temp.ppl(v_card, 'watcher') is not null and not (v_kun_email = any (public.ops_card_people(v_card, 'watcher'))))::text, 'true');
  perform pg_temp.chk('T-ASSIGN', 'the change is on the card as Mingla',
    (select count(*)::text from public.ops_work_events where card_id = v_card and action = 'people' and body = 'Kunle Adeyemi has this request now.'), '1');
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card;
  perform pg_temp.chk('T-CLAIM', 'the panel: Kunle has it, first owner, no longer unclaimed',
    (r->'assignee'->>'name') || '/' || (r->'owners'->0->>'email') || '/' || (r->>'unclaimed') || '/' || (r->'assignee'->>'me'), 'Kunle Adeyemi/' || v_kun_email || '/false/false');
  -- #4677 retest P3-4: unclaimed first, then the ones assigned to you, then the rest (same order as the Host app inbox).
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-CLAIM', 'Kunle''s Open: unclaimed, then his, then others',
    (select bool_and(k >= coalesce(lag_k, k)) from (
       select k, lag(k) over (order by o) as lag_k from (
         select o, case when (x->>'unclaimed')::boolean then 0 when (x->'assignee'->>'me')::boolean then 1 else 2 end as k
           from jsonb_array_elements(j->'rows') with ordinality t(x, o)) a) b)::text
    || '/' || (select (x->>'unclaimed')::boolean or (x->'assignee'->>'me')::boolean from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card)::text,
    'true/true');
  -- #4677 retest P3-2: the Host app inbox reads the holder's name (staff and admins only, holders only).
  perform pg_temp.chk('T-CLAIM', 'holder names: Support staff read who has a conversation',
    pg_temp.person('tao', format('select string_agg(name, '','') from public.issue_4677_support_holder_names(array[%L::uuid, %L::uuid])', pg_temp.uid('kun'), pg_temp.uid('cus'))),
    'Kunle Adeyemi');
  perform pg_temp.chk('T-CLAIM', 'holder names: a host reads none',
    coalesce(pg_temp.as_('cus', format('select count(*)::text from public.issue_4677_support_holder_names(array[%L::uuid])', pg_temp.uid('kun'))), 'null'), '0');
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''mine'')::text')::jsonb;
  perform pg_temp.chk('T-CLAIM', 'Kunle sees it in Mine, marked his',
    (select x->'assignee'->>'me' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'true');

  -- Someone else: refused with the holder's name; nothing changes.
  select count(*) into v_msgs from public.messages where conversation_id = v_conv;
  begin
    perform public.claim_support_ticket(v_st, pg_temp.uid('tao'), false);
    v_state := 'no error';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_detail = pg_exception_detail;
    v_state := v_state || ':' || sqlerrm;
  end;
  perform pg_temp.chk('T-CLAIM', 'another staff member is refused: PT409 claimed_by_other', v_state, 'PT409:claimed_by_other');
  perform pg_temp.chk('T-CLAIM', 'the refusal names the holder', v_detail, 'Kunle Adeyemi');
  perform pg_temp.chk('T-CLAIM', 'a refusal changes nothing',
    (select (assigned_staff_id = pg_temp.uid('kun'))::text from public.support_tickets where id = v_st) || '/'
    || ((select count(*) from public.messages where conversation_id = v_conv) - v_msgs)::text || '/' || pg_temp.ppl(v_card, 'owner'),
    'true/0/' || v_kun_email || ',' || v_sth_email || ',' || v_tao_email);
  begin
    perform public.claim_support_ticket(v_st, pg_temp.uid('tao'));
    v_state := 'no error';
  exception when others then
    v_state := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.chk('T-CLAIM', 'the old two-argument claim never takes over', v_state, 'PT409:claimed_by_other');
  perform pg_temp.chk('T-AUTH', 'claim_support_ticket (both forms) stays service-role only',
    has_function_privilege('authenticated', 'public.claim_support_ticket(uuid,uuid,boolean)', 'EXECUTE')::text || '/'
    || has_function_privilege('anon', 'public.claim_support_ticket(uuid,uuid,boolean)', 'EXECUTE')::text || '/'
    || has_function_privilege('authenticated', 'public.claim_support_ticket(uuid,uuid)', 'EXECUTE')::text, 'false/false/false');

  -- Take over: a note, the host told, the owners follow (Kunle, not a default owner, leaves; Seth stays).
  j := public.claim_support_ticket(v_st, pg_temp.uid('tao'), true);
  perform pg_temp.chk('T-CLAIM', 'Take over: took over from Kunle', (j->>'status') || '/' || (j->>'took_over_from_name'), 'took_over/Kunle Adeyemi');
  perform pg_temp.chk('T-CLAIM', 'the takeover note: internal, from Taofeek',
    (select string_agg(content || ':' || is_internal::text || ':' || (sender_id = pg_temp.uid('tao'))::text, ' | ') from public.messages where conversation_id = v_conv and is_internal),
    'Taofeek B took over from Kunle Adeyemi.:true:true');
  perform pg_temp.chk('T-CLAIM', 'the host sees Taofeek joined',
    (select count(*)::text from public.messages where conversation_id = v_conv and message_type = 'system' and content = 'Taofeek B from Mingla joined'), '1');
  perform pg_temp.chk('T-ASSIGN', 'takeover: the previous holder leaves the owners, default owners stay', pg_temp.ppl(v_card, 'owner'), v_sth_email || ',' || v_tao_email);
  j := pg_temp.person('kun', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-ASSIGN', 'the new holder is listed first',
    (select (x->'owners'->0->>'email') || '/' || (x->'assignee'->>'name') from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), v_tao_email || '/Taofeek B');
  -- Claiming what is already yours changes nothing.
  select count(*) into v_msgs from public.messages where conversation_id = v_conv;
  j := public.claim_support_ticket(v_st, pg_temp.uid('tao'), false);
  perform pg_temp.chk('T-CLAIM', 'claiming your own: already_yours, nothing written',
    (j->>'status') || '/' || ((select count(*) from public.messages where conversation_id = v_conv) - v_msgs)::text, 'already_yours/0');

  -- Owners to holder: an admin puts Kunle back and takes Taofeek off; Kunle holds it.
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('sth', format('select public.ops_work_update(%L::uuid, %L::jsonb, %s, %L)::text', v_card,
    jsonb_build_object('owners', jsonb_build_array(v_sth_email, v_kun_email)), v_rev, 'T4677-assign-0001'));
  perform pg_temp.chk('T-ASSIGN', 'owners changed by a person', pg_temp.ppl(v_card, 'owner'), v_kun_email || ',' || v_sth_email);
  perform pg_temp.chk('T-ASSIGN', 'the holder taken off: the Support owner added takes the conversation',
    (select (assigned_staff_id = pg_temp.uid('kun'))::text from public.support_tickets where id = v_st), 'true');
  perform pg_temp.chk('T-ASSIGN', 'and the host sees Kunle joined again',
    (select count(*)::text from public.messages where conversation_id = v_conv and message_type = 'system' and content = 'Kunle Adeyemi from Mingla joined'), '2');
  -- Only default owners left: back in the queue.
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('sth', format('select public.ops_work_update(%L::uuid, %L::jsonb, %s, %L)::text', v_card,
    jsonb_build_object('owners', jsonb_build_array(v_sth_email)), v_rev, 'T4677-assign-0002'));
  perform pg_temp.chk('T-ASSIGN', 'only a default owner left: nobody holds it, it is unclaimed again',
    (select coalesce(assigned_staff_id::text, 'none') from public.support_tickets where id = v_st) || '/'
    || (select x->>'unclaimed' from jsonb_array_elements((pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x where (x->>'card_id')::uuid = v_card),
    'none/true');
  -- A default owner listed never becomes the holder; a Support owner added to an unclaimed request does.
  perform pg_temp.chk('T-ASSIGN', 'a default owner is never made the holder by being listed', public.issue_4677_owners_to_assignee(v_card, v_sth_email)::text, null);
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('sth', format('select public.ops_work_update(%L::uuid, %L::jsonb, %s, %L)::text', v_card,
    jsonb_build_object('owners', jsonb_build_array(v_sth_email, v_kun_email)), v_rev, 'T4677-assign-0003'));
  perform pg_temp.chk('T-ASSIGN', 'adding a Support owner to an unclaimed request makes them the holder',
    (select (assigned_staff_id = pg_temp.uid('kun'))::text from public.support_tickets where id = v_st), 'true');
  -- The two triggers never echo: the guard is reset.
  perform pg_temp.chk('T-ASSIGN', 'the sync guard is left as it was found', coalesce(current_setting('mingla.support_assign_sync', true), ''), '');
end;
$t$;

-- T-CLAIM: a conversation listed unowned (no request yet) opens its request when claimed, owned by the claimer.
do $t$
declare v_st uuid; v_conv uuid; v_card uuid; v_list text[];
begin
  select owner_emails into v_list from public.ops_request_settings where id;
  update public.ops_request_settings set owner_emails = array['nobody.t4677@test.local'] where id;
  v_st := gen_random_uuid(); v_conv := gen_random_uuid();
  insert into public.conversations (id, type, linked_entity_type, name, created_by) values (v_conv, 'group', 'support', 'Unowned', pg_temp.uid('cus'));
  insert into public.support_tickets (id, requester_user_id, requester_segment, subject, status, conversation_id, origin, visibility, created_by, last_sender_kind)
  values (v_st, pg_temp.uid('cus'), 'business', 'Unowned', 'new', v_conv, 'customer', 'person', pg_temp.uid('cus'), 'customer');
  perform pg_temp.chk('T-CLAIM', 'with no default owner on the team, the conversation waits unowned',
    (select count(*)::text from public.ops_work_links where kind = 'support_conversation' and target_id = v_st), '0');
  perform pg_temp.chk('T-CLAIM', 'the unowned row is unclaimed and Take it applies',
    (select (x->>'unclaimed') || '/' || (x->>'claimable') from jsonb_array_elements((pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb)->'rows') x
      where (x->>'support_ticket_id')::uuid = v_st), 'true/true');
  perform public.claim_support_ticket(v_st, pg_temp.uid('kun'), false);
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  perform pg_temp.chk('T-CLAIM', 'claimed: its request opens, owned by the claimer', coalesce(pg_temp.ppl(v_card, 'owner'), 'no card'), pg_temp.email('kun'));
  update public.ops_request_settings set owner_emails = v_list where id;
end;
$t$;

-- ───────────────────────────── T-ROUND2 ─────────────────────────────
-- Round 2 of Seth's walkthrough (live host and staff chat): the list's last
-- line is a person's words, every status path keeps the board column in
-- step, "Reopened automatically" is staff-only, titles read by the host's
-- subject first and never end on a dangling label.
do $t$
declare v text; j jsonb; r jsonb; v_st uuid; v_card uuid; v_conv uuid; v_rev bigint;
begin
  -- Titles: a label a removed link leaves behind goes too.
  perform pg_temp.chk('T-ROUND2', 'title: "Receipt:" left by a link is dropped', public.issue_4677_message_title('My payout failed. Receipt: https://pay.example/r/1'), 'My payout failed.');
  perform pg_temp.chk('T-ROUND2', 'title: a line that is only a label and a link is skipped', public.issue_4677_message_title(E'Receipt: https://pay.example/r/1\nThe payout never came'), 'The payout never came');
  perform pg_temp.chk('T-ROUND2', 'title: a longer lead-in keeps its words, loses its colon', public.issue_4677_message_title('Here is my receipt: https://pay.example/r/1'), 'Here is my receipt');
  perform pg_temp.chk('T-ROUND2', 'title: a label with a value stays', public.issue_4677_message_title('Order number: 12345'), 'Order number: 12345');
  perform pg_temp.chk('T-ROUND2', 'subject: the host''s own words are kept', public.issue_4677_host_subject('My payout is late', 'Hello'), 'My payout is late');
  perform pg_temp.chk('T-ROUND2', 'subject: a server default or the copied first line is no subject',
    coalesce(public.issue_4677_host_subject('Payouts', 'x'), 'null') || '/' || coalesce(public.issue_4677_host_subject('Help request', 'x'), 'null')
    || '/' || coalesce(public.issue_4677_host_subject('Where is it?', E'Where is it?\nmore'), 'null') || '/' || coalesce(public.issue_4677_host_subject('', 'x'), 'null'),
    'null/null/null/null');

  -- A host request with its own subject.
  v_st := gen_random_uuid();
  v := pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L, %L::uuid[], %L::jsonb, %L::uuid)::text',
    v_st, 'host', 'payouts', 'My payout is late', E'Hello\nIt was due Friday.', '{}', '{}', pg_temp.id('BRAND')));
  if v is distinct from v_st::text then raise exception 'T-ROUND2 setup: %', v; end if;
  select l.card_id into v_card from public.ops_work_links l where l.kind = 'support_conversation' and l.target_id = v_st;
  select conversation_id into v_conv from public.support_tickets where id = v_st;
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-ROUND2', 'Support staff read the request by the host''s subject',
    (select x->>'title' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'My payout is late');
  j := pg_temp.person('ray', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-ROUND2', 'a Work-board-only teammate still reads "Message from {first name} ({brand})"',
    (select x->>'title' from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card), 'Message from Bisi (Harmattan Club T4677)');
  perform pg_temp.lk('T-ROUND2', 'the card never carries the subject', (select title from public.ops_work_cards where id = v_card), 'Message from Bisi (Harmattan Club T4677)%');
  v_st := gen_random_uuid();
  perform pg_temp.as_('cus', format('select public.issue_4382_create_customer_ticket(%L::uuid, %L, %L, %L, %L)::text', v_st, 'host', 'payouts', 'Payouts', E'Receipt: https://pay.example/r/2\nStill nothing'));
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  perform pg_temp.chk('T-ROUND2', 'no subject of its own (the topic default): the first-line rule, with no dangling label',
    (select x->>'title' from jsonb_array_elements(j->'rows') x where (x->>'support_ticket_id')::uuid = v_st), 'Still nothing');
  select l.target_id into v_st from public.ops_work_links l where l.card_id = v_card and l.kind = 'support_conversation';

  -- Every status path keeps the column in step (card status / column name / conversation).
  perform pg_temp.chk('T-ROUND2', 'new: To do, conversation new',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'todo/To do/new');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('tao'), true, 'Looking now.');
  perform pg_temp.chk('T-ROUND2', 'staff Send: To do, conversation open',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'todo/To do/open');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('tao'), true, 'Which bank?', array[]::uuid[], false, now() + interval '1 day', 'We will check back.');
  perform pg_temp.chk('T-ROUND2', 'Send and wait: In progress, conversation pending',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'doing/In progress/pending');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('cus'), false, 'GTBank, thanks.');
  perform pg_temp.chk('T-ROUND2', 'host reply reopens: To do, conversation open',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'todo/To do/open');

  -- The list's last line is the host's reply, never "Reopened automatically"
  -- (one transaction: the times are set apart so the system line is the newest).
  update public.messages set created_at = now() + interval '1 minute' where conversation_id = v_conv and content = 'GTBank, thanks.';
  update public.messages set created_at = now() + interval '2 minutes' where conversation_id = v_conv and content = 'Reopened automatically';
  j := pg_temp.person('tao', 'select public.issue_4677_requests(''open'')::text')::jsonb;
  select x into r from jsonb_array_elements(j->'rows') x where (x->>'card_id')::uuid = v_card;
  perform pg_temp.chk('T-ROUND2', 'the list previews the host''s reply, not the system line', (r->'last_message'->>'text') || '/' || (r->'last_message'->>'kind'), 'GTBank, thanks./host');
  -- "Reopened automatically" is staff-only; "joined" stays visible to the host.
  perform pg_temp.chk('T-ROUND2', 'the reopen line is written, internal',
    (select count(*)::text || '/' || bool_and(is_internal)::text from public.messages where conversation_id = v_conv and content = 'Reopened automatically'), '1/true');
  perform public.claim_support_ticket(v_st, pg_temp.uid('tao'), false);
  perform pg_temp.chk('T-ROUND2', 'the host never reads the reopen line, and reads "joined"',
    pg_temp.as_('cus', format('select (select count(*) from public.messages where conversation_id = %L and content = %L)::text || ''/'' || (select count(*) from public.messages where conversation_id = %L and content like %L)::text',
      v_conv, 'Reopened automatically', v_conv, '% from Mingla joined')), '0/1');
  perform pg_temp.chk('T-ROUND2', 'Support staff read the reopen line',
    pg_temp.as_('tao', format('select count(*)::text from public.messages where conversation_id = %L and content = %L', v_conv, 'Reopened automatically')), '1');

  -- Board drag to In progress, then a host reply: back to To do.
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('kun', format('select public.ops_work_move(%L::uuid, %L::uuid, %s)::text', v_card, public.ops_status_default('doing'), v_rev));
  perform pg_temp.chk('T-ROUND2', 'board drag to In progress: conversation pending',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'doing/In progress/pending');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('cus'), false, 'Any news?');
  perform pg_temp.chk('T-ROUND2', 'host reply after a board drag: To do, conversation open',
    (select w.status || '/' || s.name || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'todo/To do/open');

  -- Close by an owner who is not the watcher: In review. A host reply takes it back to To do.
  select revision into v_rev from public.ops_work_cards where id = v_card;
  v := pg_temp.person('sth', format('select public.ops_work_close(%L::uuid, %L::jsonb, %L, %s)::text', v_card, '[{"kind":"text","text":"Closed from Support in Work; the host was told."}]', 'Closed.', v_rev));
  perform pg_temp.chk('T-ROUND2', 'close by an owner: In review, waiting for the watcher',
    (select w.status || '/' || s.name || '/' || (w.review_requested_at is not null)::text from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id where w.id = v_card), 'doing/In review/true');
  perform public.issue_4382_post_support_message(v_st, pg_temp.uid('cus'), false, 'Wait, one more thing.');
  perform pg_temp.chk('T-ROUND2', 'host reply during the review: To do, the close withdrawn, conversation open',
    (select w.status || '/' || s.name || '/' || (w.review_requested_at is null)::text || '/' || st.status from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id, public.support_tickets st where w.id = v_card and st.id = v_st), 'todo/To do/true/open');
  perform pg_temp.chk('T-ROUND2', 'the move is recorded on the card as Mingla',
    (select count(*)::text from public.ops_work_events where card_id = v_card and action = 'status' and actor_email = 'system@usemingla.com' and body like 'Waiting on us: the host wrote%'), '3');
  -- Closed by the watcher (confirmed): Done, Closed.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now(), closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  perform pg_temp.chk('T-ROUND2', 'close: Done',
    (select w.status || '/' || s.grp from public.ops_work_cards w join public.ops_work_statuses s on s.id = w.status_id where w.id = v_card), 'done/done');
end;
$t$;

-- ───────────────────────────── T-GROUP ─────────────────────────────
-- Seth's live demo: Ada saw "Reference SDTHRC" on the Dates screen with a new
-- code (pg_42501) while the screen's request was open for another code. It
-- must count on that request, not open "(ref ...)".
do $t$
declare j jsonb; v_card uuid; v_new uuid; v_cards bigint; v_n bigint;
begin
  update public.ops_app_error_hits set created_at = created_at - interval '25 hours' where user_id = pg_temp.uid('cus');
  insert into public.profiles (id, display_name) values (pg_temp.uid('cus'), 'Ada Host') on conflict (id) do update set display_name = excluded.display_name;
  v_card := (select card_id from public.ops_app_error_groups where group_key = 'host:event_dates_load');
  perform pg_temp.keep('DATES', v_card);
  v_cards := (select count(*) from public.ops_work_cards);
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'event_dates_load', 'code', 'event_dates_unavailable',
    'reference', 'SDTAAA', 'route', '/event/abc/dates', 'app_version', '1.3.2', 'platform', 'web', 'brand_id', pg_temp.id('BRAND')));
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'event_dates_load', 'code', 'pg_42501',
    'reference', 'SDTHRC', 'route', '/event/abc/dates', 'app_version', '1.3.2', 'platform', 'web', 'brand_id', pg_temp.id('BRAND')));
  perform pg_temp.chk('T-GROUP', 'a new code on the same screen answers ok on the request', j::text, '{"ok": true, "request": true}');
  perform pg_temp.chk('T-GROUP', 'no new card: both codes count on the screen''s one request',
    ((select count(*) from public.ops_work_cards) - v_cards)::text || '/' || (select (card_id = v_card)::text from public.ops_app_error_groups where group_key = 'host:event_dates_load'), '0/true');
  perform pg_temp.chk('T-GROUP', 'one open request titled by the screen, none with a ref',
    (select count(*)::text from public.ops_work_cards w where w.status <> 'done' and w.archived_at is null and w.title like 'From the app: Event dates%'), '1');
  perform pg_temp.chk('T-GROUP', 'the screen''s seen count covers every code',
    (select seen_count::text from public.ops_app_error_groups where group_key = 'host:event_dates_load'), '3');
  perform pg_temp.chk('T-GROUP', 'per-code detail rows are kept, each with its own count',
    (select string_agg(code || '=' || seen_count, ',' order by code) from public.ops_app_error_reports where group_key = 'host:event_dates_load'),
    'event_dates_unavailable=1,pg_42501=1,unrecognised_error=1');
  perform pg_temp.chk('T-GROUP', 'the request lists every code, newest first, with its plain cause',
    (select string_agg((c->>'code') || ':' || coalesce(c->>'code_label', '-') || ':' || (c->>'seen_count'), '|' order by o)
       from jsonb_array_elements(public.ops_ticket_json(v_card)->'app_error'->'codes') with ordinality x(c, o)),
    'pg_42501:Permission refused by the database:1|event_dates_unavailable:The dates could not be read:1|unrecognised_error:-:1');
  perform pg_temp.chk('T-GROUP', 'the request''s latest code and seen count',
    (select (public.ops_ticket_json(v_card)->'app_error'->>'code') || '/' || (public.ops_ticket_json(v_card)->'app_error'->>'seen_count')), 'pg_42501/3');
  -- Closed, seen again within 7 days: reopened, the owners and watcher told.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now() - interval '6 days', closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  v_n := (select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card));
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'event_dates_load', 'code', 'pg_42501', 'reference', 'SDTBBB', 'brand_id', pg_temp.id('BRAND')));
  perform pg_temp.chk('T-GROUP', 'closed 6 days ago and seen again: the same request reopens in To do, still counting',
    (select (g.card_id = v_card)::text || '/' || w.status || '/' || coalesce(w.closed_at::text, 'open') || '/' || g.seen_count
       from public.ops_app_error_groups g join public.ops_work_cards w on w.id = g.card_id where g.group_key = 'host:event_dates_load'), 'true/todo/open/4');
  perform pg_temp.chk('T-GROUP', 'the reopening tells the owners and the watcher',
    ((select count(*) from public.team_mentions where source_id in (select e.id from public.ops_work_events e where e.card_id = v_card)) - v_n)::text, '3');
  perform pg_temp.chk('T-GROUP', 'the reopened request keeps its plain title',
    (select title from public.ops_work_cards where id = v_card), 'From the app: Event dates couldn''t load');
  -- Closed 8 days ago: a fresh request with the same plain title, counted afresh.
  perform set_config('ops.review_confirmed', 'on', true);
  update public.ops_work_cards set status = 'done', closed_at = now() - interval '8 days', closed_by = 'kunle.t4677@test.local', close_kind = 'done' where id = v_card;
  perform set_config('ops.review_confirmed', '', true);
  j := pg_temp.report('cus', jsonb_build_object('surface', 'host', 'screen', 'event_dates_load', 'code', 'event_dates_unavailable', 'reference', 'SDTCCC', 'brand_id', pg_temp.id('BRAND')));
  v_new := (select card_id from public.ops_app_error_groups where group_key = 'host:event_dates_load');
  perform pg_temp.keep('DATES2', v_new);
  perform pg_temp.chk('T-GROUP', 'closed 8 days ago: a fresh request, counted afresh, the same plain title, the old one still closed',
    (v_new <> v_card)::text || '/' || (select seen_count::text from public.ops_app_error_groups where group_key = 'host:event_dates_load')
      || '/' || (select title from public.ops_work_cards where id = v_new) || '/' || (select status from public.ops_work_cards where id = v_card),
    'true/1/From the app: Event dates couldn''t load/done');
  perform pg_temp.chk('T-GROUP', 'the old request keeps counting its own sightings',
    (public.ops_ticket_json(v_card)->'app_error'->>'seen_count') || '/' || (public.ops_ticket_json(v_new)->'app_error'->>'seen_count'), '4/1');
end;
$t$;

-- ───────────────────────────── T-LIVE ─────────────────────────────
do $t$
declare v text;
begin
  perform pg_temp.chk('T-LIVE', 'every accepted report touches the screen''s live row (request and count)',
    (select (s.card_id = g.card_id and s.seen_count = g.seen_count and s.changed_at > now() - interval '1 minute')::text
       from public.ops_app_error_signals s join public.ops_app_error_groups g using (group_key) where s.group_key = 'host:event_dates_load'), 'true');
  perform pg_temp.chk('T-LIVE', 'the live row is published for realtime',
    exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ops_app_error_signals')::text, 'true');
  perform pg_temp.chk('T-LIVE', 'the live row holds no user data (its columns)',
    (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'ops_app_error_signals'),
    'group_key,card_id,seen_count,changed_at');
  perform pg_temp.chk('T-LIVE', 'anon cannot read it', has_table_privilege('anon', 'public.ops_app_error_signals', 'SELECT')::text, 'false');
  v := pg_temp.person('tao', 'select (count(*) > 0)::text from public.ops_app_error_signals');
  perform pg_temp.chk('T-LIVE', 'Support staff receive the live rows', v, 'true');
  v := pg_temp.person('ray', 'select (count(*) > 0)::text from public.ops_app_error_signals');
  perform pg_temp.chk('T-LIVE', 'a Work board user receives the live rows', v, 'true');
  v := pg_temp.person('cus', 'select count(*)::text from public.ops_app_error_signals');
  perform pg_temp.chk('T-LIVE', 'a host receives nothing', v, '0');
  v := pg_temp.person('exp', 'select count(*)::text from public.ops_app_error_signals');
  perform pg_temp.chk('T-LIVE', 'an Explorer receives nothing', v, '0');
  v := pg_temp.person('ray', 'update public.ops_app_error_signals set seen_count = 0 returning 1');
  perform pg_temp.lk('T-LIVE', 'nobody can write it from the app', v, 'ERR:42501:%');
  v := pg_temp.person('cus', 'insert into public.ops_app_error_signals (group_key) values (''host:x'') returning 1');
  perform pg_temp.lk('T-LIVE', 'a host cannot forge one', v, 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── T-SIGHT ─────────────────────────────
do $t$
declare j jsonb; v text; r jsonb;
begin
  j := pg_temp.person('tao', format('select public.issue_4677_app_error_sightings(%L::uuid)::text', pg_temp.id('DATES')))::jsonb;
  perform pg_temp.chk('T-SIGHT', 'Support staff read every sighting of the request, newest first',
    (j->>'total') || '/' || (select string_agg(coalesce(x->>'reference', '-'), ',' order by o) from jsonb_array_elements(j->'rows') with ordinality y(x, o)),
    '4/SDTBBB,SDTHRC,SDTAAA,-');
  r := j->'rows'->1;
  perform pg_temp.chk('T-SIGHT', 'a sighting: name, brand, reference, cause, version, platform, route',
    concat_ws('|', r->>'person_name', r->>'person_kind', r->>'brand_name', r->>'reference', r->>'cause', r->>'app_version', r->>'platform', r->>'route', r->>'screen_label'),
    'Ada Host|host|Harmattan Club T4677|SDTHRC|Permission refused by the database|1.3.2|web|/event/abc/dates|Event dates');
  perform pg_temp.chk('T-SIGHT', 'a teammate who saw it is marked as the team',
    (j->'rows'->3->>'person_kind'), 'team');
  perform pg_temp.chk('T-SIGHT', 'no message text and no user id in a sighting',
    (j::text ~ (pg_temp.uid('cus')::text || '|secret'))::text, 'false');
  v := pg_temp.person('kun', format('select (public.issue_4677_app_error_sightings(%L::uuid)->>''total'')', pg_temp.id('DATES')));
  perform pg_temp.chk('T-SIGHT', 'an admin reads them too', v, '4');
  v := pg_temp.person('ray', format('select public.issue_4677_app_error_sightings(%L::uuid)::text', pg_temp.id('DATES')));
  perform pg_temp.lk('T-SIGHT', 'a Work-board-only teammate is refused', v, 'ERR:42501:forbidden:%');
  v := pg_temp.person('cus', format('select public.issue_4677_app_error_sightings(%L::uuid)::text', pg_temp.id('DATES')));
  perform pg_temp.lk('T-SIGHT', 'a host is refused, even one who saw it', v, 'ERR:42501:forbidden:%');
  v := pg_temp.person('exp', format('select public.issue_4677_app_error_sightings(%L::uuid)::text', pg_temp.id('DATES')));
  perform pg_temp.lk('T-SIGHT', 'an Explorer is refused', v, 'ERR:42501:forbidden:%');
  perform pg_temp.chk('T-SIGHT', 'anon cannot call it', has_function_privilege('anon', 'public.issue_4677_app_error_sightings(uuid)', 'EXECUTE')::text, 'false');
end;
$t$;

-- ───────────────────────────── T-SEARCH ─────────────────────────────
do $t$
declare j jsonb; v text; r jsonb;
begin
  j := pg_temp.person('tao', 'select public.issue_4677_request_search(''sdthrc'')::text')::jsonb;
  r := j->'rows'->0;
  perform pg_temp.chk('T-SEARCH', 'a host reference, any case, finds its request and the matching sighting',
    jsonb_array_length(j->'rows')::text || '/' || (r->>'card_id') || '/' || (r->>'match') || '/' || (r->>'matched') || '/' || (r->>'source'),
    '1/' || pg_temp.id('DATES')::text || '/reference/SDTHRC/app');
  perform pg_temp.chk('T-SEARCH', 'the matching sighting is named',
    (r->>'sighting_id'), (select id::text from public.ops_app_error_hits where reference = 'SDTHRC'));
  j := pg_temp.person('tao', 'select public.issue_4677_request_search(''SDTC'')::text')::jsonb;
  perform pg_temp.chk('T-SEARCH', 'the start of a reference finds it too',
    (select string_agg(x->>'matched', ',') from jsonb_array_elements(j->'rows') x), 'SDTCCC');
  j := pg_temp.person('tao', 'select public.issue_4677_request_search(''ada'')::text')::jsonb;
  perform pg_temp.chk('T-SEARCH', 'a host''s name finds the requests they saw an error on',
    (select count(*)::text from jsonb_array_elements(j->'rows') x where x->>'match' = 'host' and (x->>'card_id')::uuid in (pg_temp.id('DATES'), pg_temp.id('DATES2'))), '2');
  j := pg_temp.person('tao', 'select public.issue_4677_request_search(''harmattan'')::text')::jsonb;
  perform pg_temp.chk('T-SEARCH', 'a brand name finds app error requests and host conversations',
    (select (count(*) filter (where x->>'source' = 'app') > 0 and count(*) filter (where x->>'source' = 'conversation') > 0)::text
       from jsonb_array_elements(j->'rows') x), 'true');
  j := pg_temp.person('tao', 'select public.issue_4677_request_search(''%%'')::text')::jsonb;
  perform pg_temp.chk('T-SEARCH', 'a wildcard is matched literally', jsonb_array_length(j->'rows')::text, '0');
  v := pg_temp.person('tao', 'select public.issue_4677_request_search(''x'')::text');
  perform pg_temp.lk('T-SEARCH', 'one character is refused', v, 'ERR:22023:invalid_query:%');
  v := pg_temp.person('ray', 'select public.issue_4677_request_search(''SDTHRC'')::text');
  perform pg_temp.lk('T-SEARCH', 'a Work-board-only teammate is refused', v, 'ERR:42501:forbidden:%');
  v := pg_temp.person('cus', 'select public.issue_4677_request_search(''SDTHRC'')::text');
  perform pg_temp.lk('T-SEARCH', 'a host is refused, even for their own reference', v, 'ERR:42501:forbidden:%');
  perform pg_temp.chk('T-SEARCH', 'anon cannot call it', has_function_privilege('anon', 'public.issue_4677_request_search(text)', 'EXECUTE')::text, 'false');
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
  if v_all < 60 then raise exception '#4677 implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4677 implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4677 implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
