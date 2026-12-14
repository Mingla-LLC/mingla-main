-- Issue #4847 M29 (a host card is a person) -- implementor suite for
-- 20290115084847_issue_4847_m29_person_cards.sql on the fully replayed PG17 schema. Everything is rolled back.
-- Fixtures use the demo brands (Harmattan, Lantern) and +234 000 numbers only.
--
-- MINGLA-INVARIANT: I-CRM-HOST-CARD-IS-A-PERSON | issue #4847 | a host card's title is its person; a card whose person is not known yet is titled by its business and cannot move past Contacted.
-- MINGLA-INVARIANT: I-CRM-PERSON-REVIEW-PERSON-ONLY | issue #4847 | crm_person_review_confirm and _fix refuse an agent caller.
--
--   CREATE    a person named in "contact" becomes the title and the typed name its business; person_known false
--             (or a place-pool card with nobody named) is a "contact not known yet" card titled by its business;
--             two people with the same name at two businesses are two cards; the same person at the same
--             business is a duplicate.
--   CONVERT   crm_4847_person_cards_convert: a card with a person in contact is renamed to the person, its old
--             title kept as the business, one History line "Renamed to the person: was <old title>." and a row in
--             the Review batch; a card with nobody in contact becomes "contact not known yet" (no History, no
--             review); a card whose contact is only an email joins the batch as unclear.
--   GATE      a "not known yet" card moves to Contacted but not past it ("Add the person you're talking to before
--             moving past ..."), crm_move_preview says 'person'; once the person is added the gate is gone; Live
--             (moved by the system) keeps its own proof.
--   SYNC      (M45) update_records' contact never renames a card and a new title never overwrites the contact;
--             crm_record_set_person names the person on purpose; business_name and person_known
--             through crm_record_update; crm_record_set_person writes History and refuses a card with no business.
--   SEARCH    crm_duplicate_check, ops_link_search and find_records (team_agent_records_find) find a card by its
--             business; the link label is "Person · Business".
--   DEMO      crm_demo_create_record makes a card named after the booker with the venue as its business; a
--             booking linked to a "not known yet" card names its person.
--   REVIEW    the batch counts done of total; confirm and fix are a person's (an agent is refused); fix with a name
--             renames, fix with nothing marks "contact not known yet" titled by the old title.
--   READS     crm_record_get, crm_board_list and Next up's row carry person_known and the business line; an
--             automation's card name stays the business.
--   GRANTS    anon cannot call the new functions; the helpers are the server's only.
--
-- FAILS-ON-REVERT: without M29 crm_records has no person_known (CREATE fails at the first check).
--
-- Run from the repository root as supabase_admin.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48470000-0000-4000-c290-000000000001', 'seth.m294847@test.local'),
  ('tao',  '48470000-0000-4000-c290-000000000002', 'tao.m294847@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.m294847@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who <> 'seth';

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_ids (k text primary key, id uuid not null) on commit drop;

create function pg_temp.claims(p_who text) returns void
language plpgsql as $fn$
declare v_id uuid; v_email text;
begin
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  perform set_config('request.jwt.claim.sub', v_id::text, true);
  perform set_config('request.jwt.claim.email', v_email, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'email', v_email, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.role', '', true);
end;
$fn$;
create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    perform pg_temp.claims(p_who);
    set local role authenticated;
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
  values (gen_random_uuid(), v_email, v_id, 'claude', 'update_records', pg_current_xact_id(), clock_timestamp());
  return pg_temp.as_(p_who, p_sql);
end;
$fn$;
-- As a signed-in person, but run by the server (for service-role readers such as team_agent_records_find).
create function pg_temp.server_as(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  perform pg_temp.next_request();
  begin
    perform pg_temp.claims(p_who);
    execute p_sql into v_out;
    return v_out;
  exception when others then
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.raw(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    execute p_sql into v_out;
    return coalesce(v_out, 'ok');
  exception when others then
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.chk(p_test text, p_label text, p_got text, p_want text) returns void
language plpgsql as $fn$
declare v_ok boolean := p_got is not distinct from p_want;
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want ' || coalesce(p_want, 'NULL') || ')' end;
end;
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_like text) returns void
language plpgsql as $fn$
declare v_ok boolean := coalesce(p_got like p_like, false);
begin
  insert into tx_results (test, label, ok, detail) values (p_test, p_label, v_ok, format('got %s, want like %s', coalesce(p_got, 'NULL'), p_like));
  raise notice '% % %', case when v_ok then 'PASS' else 'FAIL' end, p_test, p_label || case when v_ok then '' else ' (got ' || coalesce(p_got, 'NULL') || ', want like ' || p_like || ')' end;
end;
$fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;
create function pg_temp.keep(p_k text, p_id uuid) returns uuid language sql as $fn$
  insert into tx_ids (k, id) values (p_k, p_id) on conflict (k) do update set id = excluded.id returning id
$fn$;
-- A host card made the way every path makes one.
create function pg_temp.make(p_k text, p_fields jsonb) returns text
language plpgsql as $fn$
declare v text;
begin
  v := pg_temp.raw(format('select public.crm_record_create_core(%L, %L::jsonb, %L, NULL)::text', 'hosts',
         p_fields || jsonb_build_object('owners', jsonb_build_array('tao.m294847@test.local')), 'seth.m294847@test.local'));
  if v like 'ERR:%' then return v; end if;
  if (v::jsonb)->>'status' = 'created' then perform pg_temp.keep(p_k, ((v::jsonb)->'record'->>'id')::uuid); end if;
  return v;
end;
$fn$;
create function pg_temp.card(p_k text) returns public.crm_records
language sql as $fn$ select * from public.crm_records where id = pg_temp.id(p_k) $fn$;
create function pg_temp.show(p_k text) returns text
language sql as $fn$
  select concat_ws('|', c.name, coalesce(c.business_name, '-'), c.person_known::text, coalesce(c.contact, '-'))
    from public.crm_records c where c.id = pg_temp.id(p_k)
$fn$;

-- ───────────────────────────── CREATE ─────────────────────────────
do $t$
declare v text;
begin
  v := pg_temp.make('femi', '{"name": "Lantern Rooftop P29", "contact": "Femi Adeyemi P29, owner", "icp": "event_organizer"}');
  perform pg_temp.chk('CREATE', 'a person in contact is the title; the typed name is the business', pg_temp.show('femi'),
    'Femi Adeyemi P29|Lantern Rooftop P29|true|Femi Adeyemi P29');
  v := pg_temp.make('cold', '{"name": "Harmattan Cold Venue P29", "person_known": false}');
  perform pg_temp.chk('CREATE', 'person_known false: a "contact not known yet" card titled by its business', pg_temp.show('cold'),
    'Harmattan Cold Venue P29|Harmattan Cold Venue P29|false|-');
  v := pg_temp.make('pool', '{"name": "Lantern Pool Venue P29", "source": "place_pool"}');
  perform pg_temp.chk('CREATE', 'a place-pool card with nobody named is "contact not known yet"', pg_temp.show('pool'),
    'Lantern Pool Venue P29|Lantern Pool Venue P29|false|-');
  v := pg_temp.make('plain', '{"name": "Kunle Plain P29"}');
  perform pg_temp.chk('CREATE', 'a name alone is the person', pg_temp.show('plain'), 'Kunle Plain P29|-|true|-');
  v := pg_temp.make('femi2', '{"name": "Harmattan Club P29", "contact": "Femi Adeyemi P29"}');
  perform pg_temp.chk('CREATE', 'the same person at another business is another card', (v::jsonb)->>'status', 'created');
  v := pg_temp.make('femi3', '{"name": "Harmattan Club P29", "contact": "Femi Adeyemi P29"}');
  perform pg_temp.chk('CREATE', 'the same person at the same business is a duplicate',
    ((v::jsonb)->>'status') || '|' || ((v::jsonb)->'existing'->>'id'), 'duplicate|' || pg_temp.id('femi2'));
  v := pg_temp.make('mail', '{"name": "Ada Mail P29", "contact": "ada.p29@lantern.test"}');
  perform pg_temp.chk('CREATE', 'an email in contact is not a person: the name stays the title', pg_temp.show('mail'),
    'Ada Mail P29|-|true|ada.p29@lantern.test');
  perform pg_temp.chk('CREATE', 'a business name is refused for a creator',
    split_part(pg_temp.raw($q$select public.crm_record_create_core('creators', '{"name": "@p29creator", "business_name": "X"}'::jsonb, 'seth.m294847@test.local', NULL)::text$q$), ':', 3),
    'field_not_for_pipeline');
  perform pg_temp.chk('CREATE', 'the person helper reads names, not details',
    concat_ws('|', public.crm_4847_person_name('Femi Adeyemi, owner'), public.crm_4847_person_name('ada@x.test · Ada Bello'),
      coalesce(public.crm_4847_person_name('+234 000 000 0001'), '-'), coalesce(public.crm_4847_person_name('front desk'), '-'),
      public.crm_4847_person_name('Bola (manager)')),
    'Femi Adeyemi|Ada Bello|-|-|Bola');
end;
$t$;

-- ───────────────────────────── CONVERT ─────────────────────────────
do $t$
declare v jsonb; v_c public.crm_records;
begin
  -- Three cards made the old way (before M29): the title is the business, the person sits in contact.
  perform set_config('mingla.crm4847_person_sync', 'off', true);
  insert into public.crm_records (pipeline, name, stage, contact, created_by, updated_by, updated_at)
  values ('hosts', 'Lantern Old Lounge P29', 'prospect', 'Tunde Okoro P29 · tunde@p29.test', 'seth.m294847@test.local', 'seth.m294847@test.local', timestamptz '2026-01-02 10:00:00+00'),
         ('hosts', 'Harmattan Old Bar P29', 'prospect', NULL, 'seth.m294847@test.local', 'seth.m294847@test.local', now()),
         ('hosts', 'Lantern Old Mail P29', 'prospect', 'info@oldmail.p29.test', 'seth.m294847@test.local', 'seth.m294847@test.local', now());
  perform set_config('mingla.crm4847_person_sync', 'on', true);
  perform pg_temp.keep('old_lounge', (select id from public.crm_records where name = 'Lantern Old Lounge P29'));
  perform pg_temp.keep('old_bar', (select id from public.crm_records where name = 'Harmattan Old Bar P29'));
  perform pg_temp.keep('old_mail', (select id from public.crm_records where name = 'Lantern Old Mail P29'));

  v := public.crm_4847_person_cards_convert(array[pg_temp.id('old_lounge'), pg_temp.id('old_bar'), pg_temp.id('old_mail')]);
  perform pg_temp.chk('CONVERT', 'the counts', concat_ws('|', v->>'renamed', v->>'unclear', v->>'not_known'), '1|1|1');
  perform pg_temp.chk('CONVERT', 'with a person: renamed, the old title is the business', pg_temp.show('old_lounge'),
    'Tunde Okoro P29|Lantern Old Lounge P29|true|Tunde Okoro P29');
  perform pg_temp.chk('CONVERT', 'the rename keeps the card where it was in every list (updated_at untouched)',
    ((pg_temp.card('old_lounge')).updated_at = timestamptz '2026-01-02 10:00:00+00')::text, 'true');
  perform pg_temp.chk('CONVERT', 'one History line says what it was called',
    (select string_agg(body || '/' || via, ';') from public.crm_activity where record_id = pg_temp.id('old_lounge')),
    'Renamed to the person: was Lantern Old Lounge P29./data_move');
  perform pg_temp.chk('CONVERT', 'with nobody in contact: "contact not known yet", no History, no review', pg_temp.show('old_bar') || '|' ||
    (select count(*) from public.crm_activity where record_id = pg_temp.id('old_bar')) || '|' ||
    (select count(*) from public.crm_person_reviews where record_id = pg_temp.id('old_bar')),
    'Harmattan Old Bar P29|Harmattan Old Bar P29|false|-|0|0');
  perform pg_temp.chk('CONVERT', 'only an email in contact: not known yet, and in the batch as unclear',
    pg_temp.show('old_mail') || '|' || (select kind || ':' || contact_was from public.crm_person_reviews where record_id = pg_temp.id('old_mail')),
    'Lantern Old Mail P29|Lantern Old Mail P29|false|info@oldmail.p29.test|unclear:info@oldmail.p29.test');
  perform pg_temp.chk('CONVERT', 'the renamed card is in the batch with its old title',
    (select kind || ':' || old_name || ':' || state from public.crm_person_reviews where record_id = pg_temp.id('old_lounge')),
    'renamed:Lantern Old Lounge P29:needs_review');
  v := public.crm_4847_person_cards_convert(array[pg_temp.id('old_lounge')]);
  perform pg_temp.chk('CONVERT', 'running it again changes nothing on a renamed card', (v->>'renamed') || '|' || pg_temp.show('old_lounge'),
    '0|Tunde Okoro P29|Lantern Old Lounge P29|true|Tunde Okoro P29');
end;
$t$;

-- ───────────────────────────── GATE ─────────────────────────────
do $t$
declare v text;
begin
  -- A first touch, so Contacted's own proof is met.
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, body, occurred_at, created_at)
  values (pg_temp.id('cold'), 'touch', 'tao.m294847@test.local', 'instagram_dm', 'outbound', 'Hi', now() - interval '1 minute', now() - interval '1 minute');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'contacted')::text$q$, pg_temp.id('cold')));
  perform pg_temp.chk('GATE', 'a "not known yet" card moves to Contacted', (v::jsonb)->'record'->>'stage', 'contacted');
  v := pg_temp.person('tao', format($q$select public.crm_record_move_stage(%L, 'demo_held')::text$q$, pg_temp.id('cold')));
  perform pg_temp.lk('GATE', 'but not past it, in plain words', v, 'ERR:22023:proof_required: Add the person you''re talking to before moving past %.');
  v := pg_temp.person('tao', format($q$select public.crm_move_preview(%L, NULL, 'demo_held')::text$q$, pg_temp.id('cold')));
  perform pg_temp.chk('GATE', 'the move preview says what is missing', (v::jsonb)->>'proof_missing', 'person');
  perform pg_temp.chk('GATE', 'Live (moved by the system) keeps its own proof',
    public.crm_stage_proof_missing(pg_temp.id('cold'), 'hosts', 'contacted', 'live'), 'brand_on_sale');
  perform pg_temp.chk('GATE', 'Lost needs only its reason', coalesce(public.crm_stage_proof_missing(pg_temp.id('cold'), 'hosts', 'contacted', 'lost'), 'none'), 'none');
  v := pg_temp.person('tao', format($q$select public.crm_record_set_person(%L, '{"person": "Bola Cold P29"}'::jsonb)::text$q$, pg_temp.id('cold')));
  perform pg_temp.chk('GATE', 'adding the person makes the card theirs', pg_temp.show('cold'),
    'Bola Cold P29|Harmattan Cold Venue P29|true|Bola Cold P29');
  perform pg_temp.chk('GATE', 'and the gate is gone (Demo booked now asks only for its demo)',
    public.crm_stage_proof_missing(pg_temp.id('cold'), 'hosts', 'contacted', 'meeting'), 'linked_demo');
  perform pg_temp.chk('GATE', 'History says the person was added',
    (select body from public.crm_activity where record_id = pg_temp.id('cold') and kind = 'note' order by created_at desc limit 1),
    'Person added: Bola Cold P29.');
end;
$t$;

-- ───────────────────────────── SYNC ─────────────────────────────
do $t$
declare v text;
begin
  -- TEST-MOD #4847 M45: editing the contact never renames a card, and a new title never overwrites the contact;
  -- a person is named on purpose (crm_record_set_person).
  v := pg_temp.person('tao', format($q$select public.crm_record_update(%L, '{"contact": "Kemi Pool P29"}'::jsonb)::text$q$, pg_temp.id('pool')));
  perform pg_temp.chk('SYNC', 'contact on a "not known yet" card is kept as typed; the card is not renamed', pg_temp.show('pool'),
    'Lantern Pool Venue P29|Lantern Pool Venue P29|false|Kemi Pool P29');
  v := pg_temp.person('tao', format($q$select public.crm_record_set_person(%L, '{"person": "Kemi Pool P29"}'::jsonb)::text$q$, pg_temp.id('pool')));
  perform pg_temp.chk('SYNC', 'naming the person on purpose makes it a person card; the old title is the business', pg_temp.show('pool'),
    'Kemi Pool P29|Lantern Pool Venue P29|true|Kemi Pool P29');
  v := pg_temp.agent('tao', format($q$select public.crm_record_update(%L, '{"name": "Kemi Pool-Ade P29"}'::jsonb)::text$q$, pg_temp.id('pool')));
  perform pg_temp.chk('SYNC', 'a new title on a person card leaves the contact as it was (an agent, through update_records)', pg_temp.show('pool'),
    'Kemi Pool-Ade P29|Lantern Pool Venue P29|true|Kemi Pool P29');
  v := pg_temp.person('tao', format($q$select public.crm_record_update(%L, '{"business_name": "Lantern Pool Terrace P29", "next_action": "Call"}'::jsonb)::text$q$, pg_temp.id('pool')));
  perform pg_temp.chk('SYNC', 'business_name and other fields together through crm_record_update',
    (v::jsonb)->'record'->>'business' || '|' || ((v::jsonb)->'record'->>'next_action') || '|' || ((v::jsonb)->>'changed'),
    'Lantern Pool Terrace P29|Call|true');
  v := pg_temp.person('tao', format($q$select public.crm_record_update(%L, '{"person_known": false}'::jsonb)::text$q$, pg_temp.id('pool')));
  perform pg_temp.chk('SYNC', 'person_known false: titled by the business again', pg_temp.show('pool'),
    'Lantern Pool Terrace P29|Lantern Pool Terrace P29|false|-');
  perform pg_temp.lk('SYNC', 'person_known true with no name is refused',
    pg_temp.person('tao', format($q$select public.crm_record_update(%L, '{"person_known": true}'::jsonb)::text$q$, pg_temp.id('pool'))),
    'ERR:22023:person_needed:%');
  perform pg_temp.lk('SYNC', 'a card with no business cannot lose its person',
    pg_temp.person('tao', format($q$select public.crm_record_set_person(%L, '{"person": null}'::jsonb)::text$q$, pg_temp.id('plain'))),
    'ERR:22023:business_needed:%');
  perform pg_temp.lk('SYNC', 'a creator card is not changed here',
    pg_temp.person('tao', format($q$select public.crm_record_set_person(%L, '{"person": "x"}'::jsonb)::text$q$,
      ((public.crm_record_create_core('creators', '{"name": "@p29creator2"}'::jsonb, 'seth.m294847@test.local', NULL))->'record'->>'id'))),
    'ERR:22023:not_a_host:%');
  v := pg_temp.person('tao', format($q$select public.crm_record_set_person(%L, '{"person": "Femi A. Adeyemi P29"}'::jsonb)::text$q$, pg_temp.id('femi')));
  perform pg_temp.chk('SYNC', 'renaming the person says the old name in History',
    (select body from public.crm_activity where record_id = pg_temp.id('femi') and kind = 'note' order by created_at desc limit 1),
    'Renamed to Femi A. Adeyemi P29: was Femi Adeyemi P29.');
end;
$t$;

-- ───────────────────────────── SEARCH ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('tao', $q$select public.crm_duplicate_check('hosts', 'Lantern Rooftop P29')::text$q$)::jsonb;
  perform pg_temp.chk('SEARCH', 'the duplicate check finds the card by its business', v->'exact'->>'id', pg_temp.id('femi')::text);
  perform pg_temp.chk('SEARCH', 'and carries the business line', v->'exact'->>'business', 'Lantern Rooftop P29');
  v := pg_temp.person('tao', $q$select public.crm_duplicate_check('hosts', 'Adeyemi P29')::text$q$)::jsonb;
  perform pg_temp.chk('SEARCH', 'the same surname at two businesses: both are look-alikes, neither is exact',
    (v->>'exact' is null)::text || '|' || (select count(*) from jsonb_array_elements(v->'similar') s where s->>'id' in (pg_temp.id('femi')::text, pg_temp.id('femi2')::text))::text,
    'true|2');
  v := pg_temp.person('tao', $q$select public.crm_duplicate_check('hosts', 'Femi Adeyemi P29')::text$q$)::jsonb;
  perform pg_temp.chk('SEARCH', 'a person''s exact name is exact', v->'exact'->>'id', pg_temp.id('femi2')::text);
  v := pg_temp.person('tao', $q$select public.ops_link_search('host', 'Rooftop P29')::text$q$)::jsonb;
  perform pg_temp.chk('SEARCH', 'Link search finds the person by the business, labelled Person · Business',
    (select r->>'label' from jsonb_array_elements(v->'results') r where r->>'id' = pg_temp.id('femi')::text),
    'Femi A. Adeyemi P29 · Lantern Rooftop P29');
  v := pg_temp.server_as('tao', $q$select public.team_agent_records_find('{"pipeline": "hosts", "q": "Old Lounge P29"}'::jsonb)::text$q$)::jsonb;
  perform pg_temp.chk('SEARCH', 'find_records finds a renamed card by its old title (now its business)',
    (select string_agg(r->>'name', ',') from jsonb_array_elements(v->'records') r), 'Tunde Okoro P29');
end;
$t$;

-- ───────────────────────────── DEMO ─────────────────────────────
do $t$
declare v text; v_b uuid; v_b2 uuid;
begin
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, phone_e164, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone)
  values ('m294847:new', 'host', 'events', 'Ngozi Booker P29', 'ngozi@p29.test', 'Harmattan Supper P29', '+2340002949001', 'instagram',
          'https://instagram.com/p29', now() + interval '3 days', 'booked', 'host-demo', 'Africa/Lagos')
  returning id into v_b;
  v := pg_temp.person('tao', format('select public.crm_demo_create_record(%L::uuid)::text', v_b));
  perform pg_temp.chk('DEMO', 'a booked demo makes a card named after the booker, the venue its business',
    concat_ws('|', (v::jsonb)->>'status', (v::jsonb)->'record'->>'name', (v::jsonb)->'record'->>'business', (v::jsonb)->'record'->>'person_known'),
    'created|Ngozi Booker P29|Harmattan Supper P29|true');
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, phone_e164, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone)
  values ('m294847:link', 'host', 'events', 'Ifeoma Linker P29', 'ifeoma@p29.test', 'Lantern Rooftop P29', '+2340002949002', 'instagram',
          'https://instagram.com/p29', now() + interval '4 days', 'booked', 'host-demo', 'Africa/Lagos')
  returning id into v_b2;
  perform pg_temp.chk('DEMO', 'the venue is matched against a person card''s business',
    (select string_agg(x->>'reason', ',') from jsonb_array_elements(public.crm_4571_demo_candidates(v_b2, NULL)) x where x->>'record_id' = pg_temp.id('femi')::text),
    'venue_name');
  v := pg_temp.person('tao', format('select public.crm_demo_link(%L::uuid, %L::uuid, %L)::text', v_b2, pg_temp.id('old_bar'), 'picked'));
  perform pg_temp.chk('DEMO', 'linking a booking to a "not known yet" card names its person (the booker)', pg_temp.show('old_bar'),
    'Ifeoma Linker P29|Harmattan Old Bar P29|true|Ifeoma Linker P29');
end;
$t$;

-- ───────────────────────────── REVIEW ─────────────────────────────
do $t$
declare v jsonb; v_t text; v_open integer;
begin
  v := pg_temp.person('tao', $q$select public.crm_person_review_queue('open', 0, 100)::text$q$)::jsonb;
  perform pg_temp.chk('REVIEW', 'the batch is named and counts done of total', (v->>'label') || '|' || ((v->>'total')::int >= 2)::text, 'Host cards are people now|true');
  perform pg_temp.chk('REVIEW', 'a renamed row shows the person, business and old title',
    (select concat_ws('|', r->>'name', r->>'business', r->>'old_name', r->>'kind') from jsonb_array_elements(v->'rows') r where r->>'record_id' = pg_temp.id('old_lounge')::text),
    'Tunde Okoro P29|Lantern Old Lounge P29|Lantern Old Lounge P29|renamed');
  v_open := (v->>'total')::int - (v->>'done')::int;
  perform pg_temp.lk('REVIEW', 'an agent may not confirm',
    pg_temp.agent('tao', format($q$select public.crm_person_review_confirm(array[%L]::uuid[])::text$q$, pg_temp.id('old_lounge'))), 'ERR:42501:needs_a_person:%');
  perform pg_temp.lk('REVIEW', 'an agent may not fix',
    pg_temp.agent('tao', format($q$select public.crm_person_review_fix(%L, 'X')::text$q$, pg_temp.id('old_lounge'))), 'ERR:42501:needs_a_person:%');
  v_t := pg_temp.person('tao', format($q$select public.crm_person_review_confirm(array[%L]::uuid[])::text$q$, pg_temp.id('old_lounge')));
  perform pg_temp.chk('REVIEW', 'confirm keeps the card as it is', ((v_t::jsonb)->>'confirmed') || '|' || pg_temp.show('old_lounge'),
    '1|Tunde Okoro P29|Lantern Old Lounge P29|true|Tunde Okoro P29');
  v := pg_temp.person('tao', $q$select public.crm_person_review_queue('open', 0, 100)::text$q$)::jsonb;
  perform pg_temp.chk('REVIEW', 'one fewer to review', ((v->>'total')::int - (v->>'done')::int)::text, (v_open - 1)::text);
  v_t := pg_temp.person('tao', format($q$select public.crm_person_review_fix(%L, 'Musa Mail P29')::text$q$, pg_temp.id('old_mail')));
  perform pg_temp.chk('REVIEW', 'fix with a name: the person is added, the row is fixed',
    pg_temp.show('old_mail') || '|' || ((v_t::jsonb)->'row'->>'state'),
    'Musa Mail P29|Lantern Old Mail P29|true|Musa Mail P29|fixed');
  v_t := pg_temp.person('tao', format($q$select public.crm_person_review_fix(%L, NULL)::text$q$, pg_temp.id('old_lounge')));
  perform pg_temp.chk('REVIEW', 'fix with nothing: "contact not known yet", titled by the old title', pg_temp.show('old_lounge'),
    'Lantern Old Lounge P29|Lantern Old Lounge P29|false|-');
  perform pg_temp.chk('REVIEW', 'and History says so',
    (select body from public.crm_activity where record_id = pg_temp.id('old_lounge') and kind = 'note' order by created_at desc limit 1),
    'Marked contact not known yet: was Tunde Okoro P29.');
end;
$t$;

-- ───────────────────────────── READS ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.person('tao', format('select public.crm_record_get(%L)::text', pg_temp.id('femi')))::jsonb;
  perform pg_temp.chk('READS', 'the card read carries person_known and the business line',
    concat_ws('|', v->'record'->>'name', v->'record'->>'business', v->'record'->>'person_known'), 'Femi A. Adeyemi P29|Lantern Rooftop P29|true');
  v := pg_temp.person('tao', $q$select public.crm_board_list('hosts')::text$q$)::jsonb;
  perform pg_temp.chk('READS', 'a board card carries the business line',
    (select r->>'business' from jsonb_array_elements(v->'records') r where r->>'id' = pg_temp.id('femi')::text), 'Lantern Rooftop P29');
  perform pg_temp.chk('READS', 'Next up''s row carries it too',
    concat_ws('|', public.crm_4847_row(pg_temp.id('old_bar'), 'hosts')->>'business', public.crm_4847_row(pg_temp.id('old_bar'), 'hosts')->>'person_known'),
    'Harmattan Old Bar P29|true');
  perform pg_temp.chk('READS', 'a "not known yet" card shows no business line (it is the title)',
    coalesce(public.crm_4847_row(pg_temp.id('old_lounge'), 'hosts')->>'business', '-'), '-');
  perform pg_temp.chk('READS', 'an automation''s card name stays the business; the contact is the person',
    concat_ws('|', public.automation_4847_card(pg_temp.id('femi'), 'hosts')->>'name', public.automation_4847_card(pg_temp.id('femi'), 'hosts')->>'contact'),
    'Lantern Rooftop P29|Femi A. Adeyemi P29');
end;
$t$;

-- ───────────────────────────── GRANTS ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('GRANTS', 'signed-in people may call the four new functions; anon may not',
    (select string_agg(f || ':' || has_function_privilege('authenticated', f, 'execute')::text || '/' || has_function_privilege('anon', f, 'execute')::text, ',' order by f)
       from unnest(array['public.crm_record_set_person(uuid,jsonb)', 'public.crm_person_review_queue(text,integer,integer)',
                         'public.crm_person_review_confirm(uuid[])', 'public.crm_person_review_fix(uuid,text)']) f),
    'public.crm_person_review_confirm(uuid[]):true/false,public.crm_person_review_fix(uuid,text):true/false,public.crm_person_review_queue(text,integer,integer):true/false,public.crm_record_set_person(uuid,jsonb):true/false');
  perform pg_temp.chk('GRANTS', 'the helpers and the conversion are the server''s only',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('crm_4847_person_name', 'crm_4847_business_line', 'crm_4847_clean_business', 'crm_4847_person_effective',
                          'crm_4847_set_person_core', 'crm_4847_person_cards_convert', 'crm_4847_record_update_fields', 'crm_4847_person_review_row')
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), 'none');
  perform pg_temp.chk('GRANTS', 'the review table answers no client',
    (has_table_privilege('authenticated', 'public.crm_person_reviews', 'select') or has_table_privilege('anon', 'public.crm_person_reviews', 'select'))::text, 'false');
  perform pg_temp.chk('GRANTS', 'every new definer function pins its search_path',
    (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and (p.proname like 'crm\_4847\_person%' or p.proname like 'crm\_person\_review%' or p.proname in ('crm_record_set_person', 'crm_4847_business_line', 'crm_4847_demo_person'))
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)), 'none');
end;
$t$;

-- ───────────────────────────── DUPES (Seth 13 Dec) ─────────────────────────────
-- A name five or more cards share is a label (a city, a campus, an import list), matched on the business instead;
-- two people at two different businesses are never a similar-name pair; "one inside the other" needs 5 letters.
do $t$
declare v_ids uuid[] := array[]::uuid[]; v uuid; i integer;
  function_pairs text;
begin
  for i in 1..5 loop
    v := gen_random_uuid(); v_ids := v_ids || v;
    insert into public.crm_records (id, pipeline, name, business_name, stage, created_by, updated_by)
    values (v, 'hosts', 'Zanzibarq Label', 'Qx Business Number ' || i, 'contacted', 'm29-dupes@usemingla.com', 'm29-dupes@usemingla.com');
  end loop;
  perform pg_temp.chk('DUPES', 'five cards sharing a label name are not paired with each other',
    (select count(*)::text from public.crm_duplicate_candidates('hosts', v_ids[1]) d
      where d.reason = 'similar_name' and (d.a_id = any(v_ids[2:5]) or d.b_id = any(v_ids[2:5]))), '0');
  insert into public.crm_records (id, pipeline, name, business_name, stage, created_by, updated_by)
  values (gen_random_uuid(), 'hosts', 'Qx Business Number 1', null, 'contacted', 'm29-dupes@usemingla.com', 'm29-dupes@usemingla.com')
  returning id into v;
  perform pg_temp.chk('DUPES', 'a label card is matched on its business',
    (select count(*)::text from public.crm_duplicate_candidates('hosts', v) d where d.reason = 'similar_name' and v_ids[1] in (d.a_id, d.b_id)), '1');
  insert into public.crm_records (id, pipeline, name, business_name, stage, created_by, updated_by) values
    (gen_random_uuid(), 'hosts', 'Tolu Dupcheckq', 'Kitewharf Kitchen', 'contacted', 'm29-dupes@usemingla.com', 'm29-dupes@usemingla.com'),
    (gen_random_uuid(), 'hosts', 'Tolu Dupcheckq', 'Moonquarry Studio', 'contacted', 'm29-dupes@usemingla.com', 'm29-dupes@usemingla.com'),
    (gen_random_uuid(), 'hosts', 'Tolu Dupcheckq', 'Kitewharf Kitchen Lagos', 'contacted', 'm29-dupes@usemingla.com', 'm29-dupes@usemingla.com');
  select string_agg(ca.business_name || '~' || cb.business_name, ',' order by ca.business_name, cb.business_name) into function_pairs
    from public.crm_duplicate_candidates('hosts', (select id from public.crm_records where name = 'Tolu Dupcheckq' and business_name = 'Kitewharf Kitchen')) d
    join public.crm_records ca on ca.id = least(d.a_id, d.b_id) join public.crm_records cb on cb.id = greatest(d.a_id, d.b_id)
   where d.reason = 'similar_name';
  perform pg_temp.lk('DUPES', 'the same person at a similar business is a pair', function_pairs, '%Kitewharf Kitchen%Kitewharf Kitchen%');
  perform pg_temp.chk('DUPES', 'the same person at another business is not', (function_pairs like '%Moonquarry%')::text, 'false');
end;
$t$;

-- ───────────────────────────── VERDICT ─────────────────────────────
do $t$
declare v_fail integer; v_n integer;
begin
  select count(*) filter (where not ok), count(*) into v_fail, v_n from tx_results;
  if v_n < 50 then raise exception 'ISSUE-4847 M29 FAIL: only % checks ran; the suite did not execute fully', v_n; end if;
  if v_fail > 0 then
    raise exception 'ISSUE-4847 M29 FAIL: % of % checks failed: %', v_fail, v_n,
      (select string_agg(test || ' ' || label || ' (' || detail || ')', '; ' order by seq) from tx_results where not ok);
  end if;
  raise notice 'ISSUE-4847 M29 PASS: % checks', v_n;
end;
$t$;

rollback;
