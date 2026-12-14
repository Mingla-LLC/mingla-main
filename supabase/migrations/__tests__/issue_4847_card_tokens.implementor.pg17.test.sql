-- Issue #4847 M44 (the email short codes) -- implementor suite for 20290115234847_issue_4847_m44_card_tokens.sql on the
-- replayed PG17 schema. Everything is rolled back. Fake people (example.test, fake @usemingla.com senders), the demo
-- brands' names only.
--
-- MINGLA-INVARIANT: I-CARD-TOKEN-FIRST-NAME-IS-A-NAME | issue #4847 | {first_name} is blank (never a city, label, role or the business's own word) when the card's "who" is not a person's name.
-- MINGLA-INVARIANT: I-CARD-TOKEN-BUSINESS-NEVER-THE-PERSON | issue #4847 | {business_name} (and the old {card_name}) is the picked or main brand, else the place, else the typed business; never the person's own name.
-- MINGLA-INVARIANT: I-CARD-TOKEN-SENDER-IS-WHO-SENDS | issue #4847 | a card email is signed by the person sending ({sender_first_name} and the old {owner_first_name}); an automation by the card's owner.
--
--   NAME     a person's first name; a city ("Abuja"), an import label ("Lagos ICP 3 · Bars"), lower case, an acronym,
--            the business's own first word: blank; a title keeps the surname ("Mr Bello").
--   BRAND    many brands: the main one by default, a picked one when it is theirs, a brand that is not theirs is
--            ignored; the brands come back main first; no brand: the place, else the typed business, else blank.
--   SENDER   automations: the card's owner; a card email: the person sending.
--   OLD      setup_card_tokens keeps business / owner_* and adds the new names; the automation card carries tokens.
--   VALIDATE new names, old names and {token|words} are accepted; an unknown name and bad words are refused.
--   DRAFT    the round email draft uses fallbacks for the name, business and city.
--
-- FAILS-ON-REVERT: without M44 crm_4847_card_tokens does not exist and NAME fails at the first check.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474400-0000-4000-c000-000000000001', 'seth.m44@example.test'),
  ('bayo', '48474400-0000-4000-c000-000000000002', 'bayo.m44@usemingla.com'),
  ('kemi', '48474400-0000-4000-c000-000000000003', 'kemi.m44@usemingla.com');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at)
  select email, case when who = 'seth' then 'owner' else 'admin' end, 'active', now() from tx_people;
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
    execute p_sql into v_out;
    reset role;
    return v_out;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$fn$;
create function pg_temp.anon(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role anon;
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
  values (p_test, p_label, p_got is not distinct from p_want, format('got %s, want %s', coalesce(left(p_got, 600), '<null>'), coalesce(p_want, '<null>')));
$fn$;
create function pg_temp.lk(p_test text, p_label text, p_got text, p_pattern text) returns void
language sql as $fn$
  insert into tx_results (test, label, ok, detail)
  values (p_test, p_label, coalesce(p_got like p_pattern, false), format('got %s, want like %s', coalesce(left(p_got, 600), '<null>'), p_pattern));
$fn$;
create function pg_temp.id(p_k text) returns uuid language sql as $fn$ select id from tx_ids where k = p_k $fn$;

-- A host card (title = the person unless p_known is false), owned by p_owner, with an email.
create function pg_temp.card(p_k text, p_name text, p_known boolean default true, p_business text default null,
                             p_owner text default 'bayo', p_pipeline text default 'hosts') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into tx_ids (k, id) values (p_k, v_id);
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by, person_known, business_name)
  values (v_id, p_pipeline, p_name, case when p_pipeline = 'hosts' then 'contacted' else (public.crm_pipeline_def(p_pipeline)->'stages'->0->>'id') end,
          'seth.m44@example.test', 'seth.m44@example.test', p_known, p_business);
  if p_owner is not null then
    insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline, is_main)
    values (v_id, (select email from tx_people where who = p_owner), 'seth.m44@example.test', p_pipeline, true);
  end if;
  insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
  values (v_id, 'email', p_k || '@m44.example.test', public.crm_ident_key('email', p_k || '@m44.example.test'), 'seth.m44@example.test');
  return v_id;
end;
$fn$;
create function pg_temp.tok(p_k text, p_key text, p_brand uuid default null, p_sender text default null) returns text
language sql as $fn$ select public.crm_4847_card_tokens(pg_temp.id(p_k), null, p_brand, p_sender)->'values'->>p_key $fn$;

-- The demo brands (made here, so the suite needs no seed).
set local session_replication_role = replica;
insert into public.brands (id, account_id, name, slug, city)
select b.id, gen_random_uuid(), b.name, b.slug, 'Lagos'
  from (values ('48474400-0000-4000-b000-000000000001'::uuid, 'Harmattan Club', 'harmattan-club-m44'),
               ('48474400-0000-4000-b000-000000000002'::uuid, 'Lantern Room', 'lantern-room-m44')) b(id, name, slug);
set local session_replication_role = origin;

do $t$
begin
  perform pg_temp.card('ada', 'Ada Okafor');
  perform pg_temp.card('abuja', 'Abuja');
  perform pg_temp.card('label', 'Lagos ICP 3 · Bars and lounges');
  perform pg_temp.card('lower', 'official page');
  perform pg_temp.card('acro', 'UNILAG events');
  perform pg_temp.card('mr', 'Mr Bello');
  perform pg_temp.card('same', 'Harmattan', true, 'Harmattan Club');
  perform pg_temp.card('unknown', 'Lantern Rooftop', false, null);
  perform pg_temp.chk('NAME', 'a person: their first name', pg_temp.tok('ada', 'first_name'), 'Ada');
  perform pg_temp.chk('NAME', 'a person: their full name', pg_temp.tok('ada', 'name'), 'Ada Okafor');
  perform pg_temp.chk('NAME', 'a city is not a name', pg_temp.tok('abuja', 'first_name'), '');
  perform pg_temp.chk('NAME', 'a city: no full name either', pg_temp.tok('abuja', 'name'), '');
  perform pg_temp.chk('NAME', 'an import label is not a name', pg_temp.tok('label', 'first_name'), '');
  perform pg_temp.chk('NAME', 'lower case is not a name', pg_temp.tok('lower', 'first_name'), '');
  perform pg_temp.chk('NAME', 'an acronym is not a name', pg_temp.tok('acro', 'first_name'), '');
  perform pg_temp.chk('NAME', 'a title keeps the surname', pg_temp.tok('mr', 'first_name'), 'Mr Bello');
  perform pg_temp.chk('NAME', 'the business''s own first word is not a name', pg_temp.tok('same', 'first_name'), '');
  perform pg_temp.chk('NAME', 'greeting name: a plain name', public.crm_4847_greeting_name('Tunde Bello', 'Harmattan Club'), 'Tunde');
  perform pg_temp.chk('NAME', 'greeting name: nothing', public.crm_4847_greeting_name(null, null), null);
end;
$t$;

do $t$
declare v_hc uuid := '48474400-0000-4000-b000-000000000001'; v_lr uuid := '48474400-0000-4000-b000-000000000002'; v jsonb;
begin
  insert into public.crm_record_links (record_id, kind, brand_id, is_main, source, linked_by) values
    (pg_temp.id('ada'), 'brand', v_hc, true, 'hand', 'seth.m44@example.test'),
    (pg_temp.id('ada'), 'brand', v_lr, false, 'hand', 'seth.m44@example.test');
  perform pg_temp.chk('BRAND', 'many brands: the main one by default', pg_temp.tok('ada', 'business_name'), 'Harmattan Club');
  perform pg_temp.chk('BRAND', 'brand_name is the main brand', pg_temp.tok('ada', 'brand_name'), 'Harmattan Club');
  perform pg_temp.chk('BRAND', 'a picked brand of theirs', pg_temp.tok('ada', 'business_name', v_lr), 'Lantern Room');
  perform pg_temp.chk('BRAND', 'a brand that is not theirs is ignored', pg_temp.tok('mr', 'brand_name', v_lr), '');
  v := public.crm_4847_card_tokens(pg_temp.id('ada'), null, v_lr, null);
  perform pg_temp.chk('BRAND', 'the brands, main first', (select string_agg(e->>'name', ',') from jsonb_array_elements(v->'brands') e), 'Harmattan Club,Lantern Room');
  perform pg_temp.chk('BRAND', 'the brand the email is about', v->>'brand_id', v_lr::text);
  perform pg_temp.chk('BRAND', 'no brand, a typed business', pg_temp.tok('same', 'business_name'), 'Harmattan Club');
  perform pg_temp.chk('BRAND', 'no brand, no business: blank, never the person', pg_temp.tok('abuja', 'business_name'), '');
  perform pg_temp.chk('BRAND', 'a contact-not-known card is titled by its business', pg_temp.tok('unknown', 'business_name'), 'Lantern Rooftop');
  perform pg_temp.chk('BRAND', 'no brand: brand_name blank', pg_temp.tok('same', 'brand_name'), '');
end;
$t$;

do $t$
begin
  perform pg_temp.chk('SENDER', 'an automation: the card''s owner', pg_temp.tok('ada', 'sender_first_name'), 'Bayo');
  perform pg_temp.chk('SENDER', 'a card email: the person sending', pg_temp.tok('ada', 'sender_first_name', null, 'kemi.m44@usemingla.com'), 'Kemi');
  perform pg_temp.chk('SENDER', 'the automation card carries the values',
    public.automation_4847_card(pg_temp.id('ada'), 'hosts')->'tokens'->>'sender_first_name', 'Bayo');
  perform pg_temp.chk('SENDER', 'the automation card: first name', public.automation_4847_card(pg_temp.id('abuja'), 'hosts')->'tokens'->>'first_name', '');
  perform pg_temp.lk('SENDER', 'a card email is prepared as the caller (brand picked, they sign)',
    pg_temp.as_('kemi', format('select (public.crm_card_email_prepare(%L, ''hosts'', %L)->''card''->''tokens'')::text', pg_temp.id('ada'), '48474400-0000-4000-b000-000000000002')),
    '%"sender_first_name": "Kemi"%');
  perform pg_temp.lk('SENDER', 'the picked brand in a card email',
    pg_temp.as_('kemi', format('select (public.crm_card_email_prepare(%L, ''hosts'', %L)->''card''->''tokens'')::text', pg_temp.id('ada'), '48474400-0000-4000-b000-000000000002')),
    '%"business_name": "Lantern Room"%');
  perform pg_temp.lk('SENDER', 'anon cannot work out tokens', pg_temp.anon(format('select public.crm_4847_card_tokens(%L)::text', pg_temp.id('ada'))), 'ERR:42501:%');
  perform pg_temp.lk('SENDER', 'a person cannot call it directly', pg_temp.as_('kemi', format('select public.crm_4847_card_tokens(%L)::text', pg_temp.id('ada'))), 'ERR:42501:%');
end;
$t$;

do $t$
declare k jsonb;
begin
  k := public.setup_card_tokens(pg_temp.id('ada'));
  perform pg_temp.chk('OLD', 'setup keeps {business}', k->>'business', 'Harmattan Club');
  perform pg_temp.chk('OLD', 'setup has {business_name}', k->>'business_name', 'Harmattan Club');
  perform pg_temp.chk('OLD', 'setup {owner_first_name} is the sender', k->>'owner_first_name', 'Bayo');
  perform pg_temp.chk('OLD', 'setup {first_name} is a name or blank', public.setup_card_tokens(pg_temp.id('abuja'))->>'first_name', '');
end;
$t$;

do $t$
declare base jsonb := '{"id":"e1","type":"email","name":"E","to":"person","from":"owner","reply_to":"owner","show_answers":false,"doc":[{"type":"rich_text","html":"<p>x</p>"}]}';
begin
  perform pg_temp.chk('VALIDATE', 'new names and fallbacks',
    public.automation_validate_flow(jsonb_build_object('steps', jsonb_build_array((base - 'doc') || '{"subject":"Hi {first_name|there} at {business_name|your events}","doc":[{"type":"rich_text","html":"<p>{brand_name} {city} {sender_first_name} {sender_name} {name}</p>"}]}')), 'hosts')->>'ok', 'true');
  perform pg_temp.chk('VALIDATE', 'old names',
    public.automation_validate_flow(jsonb_build_object('steps', jsonb_build_array(base || '{"subject":"{card_name} {owner_first_name} {owner_name}"}')), 'hosts')->>'ok', 'true');
  perform pg_temp.chk('VALIDATE', 'an unknown name',
    public.automation_validate_flow(jsonb_build_object('steps', jsonb_build_array(base || '{"subject":"{card_title|x}"}')), 'hosts')->'errors'->0->>'code', 'unknown_token:card_title');
  perform pg_temp.chk('VALIDATE', 'bad fallback words',
    public.automation_validate_flow(jsonb_build_object('steps', jsonb_build_array(base || '{"subject":"{first_name|<b>}"}')), 'hosts')->'errors'->0->>'code', 'bad_fallback:first_name');
end;
$t$;

do $t$
declare d text := (select a.draft::text from public.automations a where a.trigger->>'kind' = 'call_round');
begin
  perform pg_temp.lk('DRAFT', 'greets with a fallback', d, '%Hi {first_name|there},%');
  perform pg_temp.lk('DRAFT', 'the business with a fallback', d, '%{business_name|your events}%');
  perform pg_temp.lk('DRAFT', 'signed by the sender', d, '%{sender_first_name}%');
  perform pg_temp.chk('DRAFT', 'no {card_name} left', (d like '%{card_name}%')::text, 'false');
  perform pg_temp.chk('DRAFT', 'still a draft, not live', (select (a.live_version is null and not a.enabled)::text from public.automations a where a.trigger->>'kind' = 'call_round'), 'true');
  perform pg_temp.chk('DRAFT', 'the draft validates',
    (select public.automation_validate_flow(a.draft, 'hosts')->>'ok' from public.automations a where a.trigger->>'kind' = 'call_round'), 'true');
end;
$t$;

do $t$
declare r record; n integer := 0; f integer := 0;
begin
  for r in select * from tx_results order by seq loop
    n := n + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else f := f + 1; raise notice 'FAIL % % (%)', r.test, r.label, r.detail; end if;
  end loop;
  if f > 0 then raise exception 'ISSUE-4847 M44 FAIL: % of % checks failed', f, n; end if;
  if n < 40 then raise exception 'ISSUE-4847 M44 FAIL: only % checks ran; the suite did not execute fully', n; end if;
  raise notice '#4847 M44 card tokens implementor: % of % checks passed', n, n;
end;
$t$;

rollback;
