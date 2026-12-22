-- Issue #4959: Admin email audiences (plays, saved audiences, exact lists) -- implementor suite.
-- Runs after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- I-4959-LIST-NEVER-WIDENS was retired by 20290312004959 (Seth, 21 Dec 2026): an upload now adds its unmatched
--   emails to People as leads, so a list reaches everyone on it (I-4959-LIST-REACHES-EVERYONE, declared in
--   issue_4959_list_reaches_everyone.implementor.pg17.test.sql). Resolve still returns People rows only, and staff/test
--   list members still come back flagged is_internal (T-S5 below).
-- MINGLA-INVARIANT: I-4959-AUDIENCE-HISTORY | issue #4959 | every audience change (create, edit, archive, unarchive,
--   restore) writes a revision row and an admin_audit_log row; nothing is hard-deleted.
--
--   T-S1  tables: RLS on, no client grants.
--   T-S2  save / edit / archive / restore: revisions, audit rows, stale_revision, restore makes a new revision.
--   T-S3  access: a growth teammate reads, cannot save; an admin saves; anon cannot call.
--   T-S4  resolve and counts are service-role only.
--   T-S5  lists: only matched People rows; staff on a list come back is_internal; re-match by email after e: -> u:.
--   T-S6  rules: People-only keys equal admin_people_filter; the five audience keys; stopped_at=phone excludes otp.
--   T-S7  upcoming_ticket: future yes; past, cancelled, void no; by holder email and by user id.
--   T-S8  goal: rows come back goal_reached, not removed.
--   T-S9  exclude lists remove members; 21 lists rejected; an empty definition is audience_empty.
--   T-S10 seed: ten built-in plays equal to ACTIVATION_PLAYS; a re-run of the seed is a no-op.
--   T-S11 delivery status skipped_goal is accepted and counted by the delivery summary.
--   T-S12 list build: a dry run writes nothing; 5,001 pasted rows are refused.
--
-- FAILS-ON-REVERT: without 20290302004959 the functions and tables do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada',   '49590000-0000-4000-c000-000000000001', 't4959-ada@mingla-fixture.org'),
  ('bola',  '49590000-0000-4000-c000-000000000002', 't4959-bola@mingla-fixture.org'),
  ('kemi',  '49590000-0000-4000-c000-000000000003', 't4959-kemi@mingla-fixture.org'),
  ('ex1',   '49590000-0000-4000-c000-000000000011', 't4959-ex1@mingla-fixture.org'),
  ('ex2',   '49590000-0000-4000-c000-000000000012', 't4959-ex2@mingla-fixture.org'),
  ('sphone','49590000-0000-4000-c000-000000000013', 't4959-sphone@mingla-fixture.org'),
  ('sotp',  '49590000-0000-4000-c000-000000000014', 't4959-sotp@mingla-fixture.org'),
  ('staff', '49590000-0000-4000-c000-000000000015', 'test.t4959@mingla-fixture.org'),
  ('host',  '49590000-0000-4000-c000-000000000016', 't4959-host@mingla-fixture.org');

insert into auth.users (id, email, email_confirmed_at, created_at) select id, email, now(), now() - interval '40 days' from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values
  ('t4959-ada@mingla-fixture.org', 'admin', 'active', now()), ('t4959-bola@mingla-fixture.org', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('t4959-kemi@mingla-fixture.org', 'growth', 'active', now());

insert into public.profiles (id, email, display_name, has_completed_onboarding, is_seed, created_at, preferred_language, is_beta_tester)
select p.id, p.email, 'T ' || p.who,
       p.who in ('ex1', 'ex2', 'staff'),
       p.who in ('ada', 'bola', 'kemi'),
       now() - interval '40 days',
       case when p.who = 'ex1' then 'fr' else 'en' end,
       p.who = 'ex1'
  from tx_people p;
-- Two people signing up, stopped at different steps of sign-up step 1 (C4).
insert into public.person_journey (user_id, onboarding_furthest_step, onboarding_furthest_step_key, onboarding_furthest_step_at)
values ('49590000-0000-4000-c000-000000000013', 1, 'phone', now()), ('49590000-0000-4000-c000-000000000014', 1, 'otp', now());

-- A host with a brand and three events: one upcoming, one past, one whose only date was cancelled.
insert into public.creator_accounts (id, email, created_at) values ('49590000-0000-4000-c000-000000000016', 'ca-t4959@mingla-fixture.org', now());
insert into public.brands (id, account_id, name, slug, default_currency, payout_country, city, created_at)
values ('49590000-0000-4000-c000-000000000101', '49590000-0000-4000-c000-000000000016', 'Harmattan Club T', 'harmattan-club-t4959', 'NGN', 'NG', 'Lagos', now());
insert into public.events (id, brand_id, title, slug, status, currency, created_by, city, event_type, published_at, created_at) values
  ('49590000-0000-4000-c000-000000000201', '49590000-0000-4000-c000-000000000101', 'Future', 't4959-future', 'scheduled', 'NGN', '49590000-0000-4000-c000-000000000016', 'Lagos', 'event', now(), now()),
  ('49590000-0000-4000-c000-000000000202', '49590000-0000-4000-c000-000000000101', 'Past', 't4959-past', 'scheduled', 'NGN', '49590000-0000-4000-c000-000000000016', 'Lagos', 'event', now(), now()),
  ('49590000-0000-4000-c000-000000000203', '49590000-0000-4000-c000-000000000101', 'Cancelled', 't4959-cancel', 'scheduled', 'NGN', '49590000-0000-4000-c000-000000000016', 'Lagos', 'event', now(), now());
insert into public.event_dates (event_id, start_at, end_at, cancelled_at) values
  ('49590000-0000-4000-c000-000000000201', now() + interval '5 days', now() + interval '5 days 3 hours', null),
  ('49590000-0000-4000-c000-000000000202', now() - interval '5 days', now() - interval '5 days' + interval '3 hours', null),
  ('49590000-0000-4000-c000-000000000203', now() + interval '6 days', now() + interval '6 days 3 hours', now());
insert into public.ticket_types (id, event_id, name) values
  ('49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 'GA'),
  ('49590000-0000-4000-c000-000000000302', '49590000-0000-4000-c000-000000000202', 'GA'),
  ('49590000-0000-4000-c000-000000000303', '49590000-0000-4000-c000-000000000203', 'GA');
insert into public.orders (id, event_id, buyer_email, buyer_name, total_cents, buyer_total_cents, net_subtotal_cents, currency,
    payment_status, payment_method, source, created_at, confirmed_at, list_subtotal_cents, discount_cents, buyer_fees_cents,
    tax_cents, pricing_source, metadata, buyer_user_id) values
  -- future, no account: upcoming yes (by email)
  ('49590000-0000-4000-c000-000000000401', '49590000-0000-4000-c000-000000000201', 't4959-fut@mingla-fixture.org', 'Fut', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', null),
  -- past: no
  ('49590000-0000-4000-c000-000000000402', '49590000-0000-4000-c000-000000000202', 't4959-past@mingla-fixture.org', 'Past', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', null),
  -- cancelled date: no
  ('49590000-0000-4000-c000-000000000403', '49590000-0000-4000-c000-000000000203', 't4959-canc@mingla-fixture.org', 'Canc', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', null),
  -- future but the ticket is void: no
  ('49590000-0000-4000-c000-000000000404', '49590000-0000-4000-c000-000000000201', 't4959-void@mingla-fixture.org', 'Void', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', null),
  -- future, bought by an account (ex1): upcoming yes by user id
  ('49590000-0000-4000-c000-000000000405', '49590000-0000-4000-c000-000000000201', 't4959-ex1@mingla-fixture.org', 'Ex1', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', '49590000-0000-4000-c000-000000000011'),
  -- future, bought by someone for a holder: the holder is upcoming yes (by holder email)
  ('49590000-0000-4000-c000-000000000406', '49590000-0000-4000-c000-000000000201', 't4959-gift@mingla-fixture.org', 'Gift', 1000, 1000, 1000, 'NGN', 'paid', 'online_card', 'legacy', now(), now(), 1000, 0, 0, 0, 'computed_at_checkout', '{}', null),
  -- unpaid: never a person, never upcoming
  ('49590000-0000-4000-c000-000000000407', '49590000-0000-4000-c000-000000000201', 't4959-unpaid@mingla-fixture.org', 'Unpaid', 1000, 1000, 1000, 'NGN', 'pending', 'online_card', 'legacy', now(), null, 1000, 0, 0, 0, 'computed_at_checkout', '{}', null);
insert into public.tickets (order_id, ticket_type_id, event_id, qr_code, status) values
  ('49590000-0000-4000-c000-000000000401', '49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 't4959-qr-1', 'valid'),
  ('49590000-0000-4000-c000-000000000402', '49590000-0000-4000-c000-000000000302', '49590000-0000-4000-c000-000000000202', 't4959-qr-2', 'valid'),
  ('49590000-0000-4000-c000-000000000403', '49590000-0000-4000-c000-000000000303', '49590000-0000-4000-c000-000000000203', 't4959-qr-3', 'valid'),
  ('49590000-0000-4000-c000-000000000404', '49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 't4959-qr-4', 'void'),
  ('49590000-0000-4000-c000-000000000405', '49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 't4959-qr-5', 'valid'),
  ('49590000-0000-4000-c000-000000000407', '49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 't4959-qr-7', 'valid');
insert into public.tickets (order_id, ticket_type_id, event_id, qr_code, status, holder_email) values
  ('49590000-0000-4000-c000-000000000406', '49590000-0000-4000-c000-000000000301', '49590000-0000-4000-c000-000000000201', 't4959-qr-6', 'valid', 't4959-holder@mingla-fixture.org');

create temp table tx_ids (k text primary key, id uuid, n integer) on commit drop;

create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
  if p_who = 'anon' then
    begin
      set local role anon;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.role', 'anon', true);
      execute p_sql into v_out;
      reset role;
      return v_out;
    exception when others then
      reset role;
      return 'ERR:' || sqlstate || ':' || sqlerrm;
    end;
  end if;
  select id, email into strict v_id, v_email from tx_people where who = p_who;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', v_id::text, true);
    perform set_config('request.jwt.claim.email', v_email, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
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
create function pg_temp.svc(p_sql text) returns text
language plpgsql as $fn$
declare v_out text;
begin
  begin
    set local role service_role;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', 'service_role', true);
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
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
-- The person_keys an expanded definition resolves to (service role), sorted, comma-joined.
create function pg_temp.keys(p_def text) returns text
language sql as $fn$
  select pg_temp.svc(format($q$select coalesce(string_agg(r.email, ',' order by r.email), '') from public.admin_audience_resolve(%L::jsonb) r$q$, p_def))
$fn$;
create function pg_temp.save(p_who text, p_id uuid, p_rev integer, p_payload jsonb) returns text
language sql as $fn$
  select pg_temp.as_(p_who, format('select public.admin_audience_save(%L::uuid, %s, %L::jsonb)::text',
                                   p_id, coalesce(p_rev::text, 'null'), p_payload::text))
$fn$;

-- ───────────────────────────── T-S1 tables ─────────────────────────────
do $t$
declare v_t text;
begin
  foreach v_t in array array['admin_play_groups', 'admin_audiences', 'admin_audience_revisions', 'admin_audience_lists',
                             'admin_audience_list_members'] loop
    perform pg_temp.chk('T-S1', v_t || ' has RLS on',
      (select relrowsecurity::text from pg_class where oid = ('public.' || v_t)::regclass), 'true');
    perform pg_temp.chk('T-S1', 'authenticated cannot select ' || v_t,
      has_table_privilege('authenticated', 'public.' || v_t, 'select')::text, 'false');
    perform pg_temp.chk('T-S1', 'anon cannot select ' || v_t,
      has_table_privilege('anon', 'public.' || v_t, 'select')::text, 'false');
  end loop;
  perform pg_temp.lk('T-S1', 'an admin cannot read the table directly',
    pg_temp.as_('ada', 'select count(*)::text from public.admin_audiences'), 'ERR:42501:%');
end;
$t$;

-- ───────────────────────────── T-S10 seed ─────────────────────────────
do $t$
declare v_before text;
begin
  perform pg_temp.chk('T-S10', 'ten built-in plays', (select count(*)::text from public.admin_audiences where built_in and kind = 'play'), '10');
  perform pg_temp.chk('T-S10', 'three groups', (select string_agg(name, '|' order by position) from public.admin_play_groups), 'Explorers|Hosts|No Mingla account yet');
  perform pg_temp.chk('T-S10', 'plays equal ACTIVATION_PLAYS (name, group, rule)',
    (select string_agg(a.name || '=' || g.name || '=' || (a.definition -> 'rules' -> 0)::text, ';' order by a.id)
       from public.admin_audiences a join public.admin_play_groups g on g.id = a.group_id where a.built_in),
    'Stuck in sign-up=Explorers={"track": "signing_up"};'
    'Onboarded, never saved=Explorers={"track": "explorers", "explorer_stage": "onboarded"};'
    'Going, now dormant=Explorers={"track": "explorers", "explorer_stage": "going", "activity_status": "dormant"};'
    'Hosts with no brand=Hosts={"track": "hosts", "host_next_step": "create_brand"};'
    'Brand, no offering=Hosts={"track": "hosts", "host_next_step": "draft_offering"};'
    'Draft, not published=Hosts={"track": "hosts", "host_next_step": "publish"};'
    'Published, no bank=Hosts={"track": "hosts", "host_next_step": "connect_bank"};'
    'Bank connected, no sale=Hosts={"track": "hosts", "host_next_step": "first_sale"};'
    'Ticket buyers, no account=No Mingla account yet={"track": "no_account_buyers"};'
    'Host contacts, never bought=No Mingla account yet={"track": "no_account_contacts"}');
  perform pg_temp.chk('T-S10', 'each seeded play has one seed revision',
    (select count(*)::text from public.admin_audience_revisions where action = 'seed' and revision = 1), '10');
  perform pg_temp.chk('T-S10', 'seeded plays carry no goal, a goal label and a message',
    (select count(*)::text from public.admin_audiences where built_in and goal is null and goal_label <> '' and message <> ''), '10');
  -- Re-running the seed's insert is a no-op (ON CONFLICT (id) DO NOTHING).
  v_before := (select string_agg(id::text || revision || name, ',' order by id) from public.admin_audiences);
  insert into public.admin_audiences (id, kind, name, group_id, definition, built_in, created_by)
  values ('49590000-0000-4000-b000-000000000001', 'play', 'Changed', '49590000-0000-4000-a000-000000000001', '{}'::jsonb, true, 'x')
  on conflict (id) do nothing;
  perform pg_temp.chk('T-S10', 'a re-run of the seed leaves the rows alone',
    (select string_agg(id::text || revision || name, ',' order by id) from public.admin_audiences), v_before);
end;
$t$;

-- ───────────────────────────── T-S3 / T-S4 access ─────────────────────────────
do $t$
begin
  perform pg_temp.lk('T-S3', 'a growth teammate reads the audiences',
    pg_temp.as_('kemi', 'select jsonb_array_length(public.admin_audiences_list() -> ''audiences'')::text'), '10');
  perform pg_temp.chk('T-S3', 'a growth teammate may not manage',
    pg_temp.as_('kemi', 'select (public.admin_audiences_list() ->> ''can_manage'')'), 'false');
  perform pg_temp.lk('T-S3', 'a growth teammate cannot save',
    pg_temp.save('kemi', null, null, '{"kind":"audience","name":"Nope","definition":{"rules":[{"track":"hosts"}]}}'), 'ERR:42501:not_authorized%');
  perform pg_temp.lk('T-S3', 'anon cannot list audiences',
    pg_temp.as_('anon', 'select public.admin_audiences_list()::text'), 'ERR:42501:%');
  perform pg_temp.lk('T-S3', 'a signed-in non-teammate cannot list audiences',
    pg_temp.as_('ex1', 'select public.admin_audiences_list()::text'), 'ERR:42501:not_authorized%');
  perform pg_temp.chk('T-S3', 'an admin may manage',
    pg_temp.as_('ada', 'select (public.admin_audiences_list() ->> ''can_manage'')'), 'true');
  perform pg_temp.lk('T-S4', 'an admin cannot resolve an audience',
    pg_temp.as_('ada', 'select count(*)::text from public.admin_audience_resolve(''{"rules":[{"track":"hosts"}]}'')'), 'ERR:42501:%');
  perform pg_temp.lk('T-S4', 'an admin cannot count audiences',
    pg_temp.as_('ada', 'select public.admin_audience_match_counts(''{}'')::text'), 'ERR:42501:%');
  perform pg_temp.chk('T-S4', 'authenticated has no execute on resolve',
    has_function_privilege('authenticated', 'public.admin_audience_resolve(jsonb,text[])', 'execute')::text, 'false');
  perform pg_temp.chk('T-S4', 'anon has no execute on resolve',
    has_function_privilege('anon', 'public.admin_audience_resolve(jsonb,text[])', 'execute')::text, 'false');
  perform pg_temp.chk('T-S4', 'the service role resolves',
    pg_temp.svc('select count(*)::text from public.admin_audience_resolve(''{"rules":[{"track":"hosts"}]}'')'), '1');
end;
$t$;

-- ───────────────────────────── T-S6 rules ─────────────────────────────
do $t$
declare v_f text; v_people text; v_aud text;
begin
  -- People-only keys: the same rows admin_people_filter returns (count parity with People).
  foreach v_f in array array['{"track":"explorers"}', '{"track":"signing_up"}', '{"track":"no_account_buyers"}',
                             '{"track":"hosts"}', '{"stopped_step":"1"}'] loop
    v_people := pg_temp.svc(format($q$select coalesce(string_agg(email, ',' order by email), '') from public.admin_people_filter(%L::jsonb)$q$, v_f));
    v_aud := pg_temp.keys(format('{"rules":[%s]}', v_f));
    perform pg_temp.chk('T-S6', 'People parity for ' || v_f, v_aud, v_people);
  end loop;
  perform pg_temp.chk('T-S6', 'stopped_at=phone excludes otp',
    pg_temp.keys('{"rules":[{"track":"signing_up","stopped_at":"phone"}]}'), 't4959-sphone@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'stopped_at=otp',
    pg_temp.keys('{"rules":[{"stopped_at":"otp"}]}'), 't4959-sotp@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'signed_up=no among signing up',
    pg_temp.keys('{"rules":[{"track":"signing_up","signed_up":"no"}]}'), 't4959-sotp@mingla-fixture.org,t4959-sphone@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'signed_up=yes among explorers',
    pg_temp.keys('{"rules":[{"track":"explorers","signed_up":"yes"}]}'), 't4959-ex1@mingla-fixture.org,t4959-ex2@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'language=fr',
    pg_temp.keys('{"rules":[{"language":"fr"}]}'), 't4959-ex1@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'beta=yes',
    pg_temp.keys('{"rules":[{"beta":"yes"}]}'), 't4959-ex1@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'beta=no among explorers',
    pg_temp.keys('{"rules":[{"track":"explorers","beta":"no"}]}'), 't4959-ex2@mingla-fixture.org');
  perform pg_temp.chk('T-S6', 'two rules must both match',
    pg_temp.keys('{"rules":[{"track":"explorers"},{"language":"en"}]}'), 't4959-ex2@mingla-fixture.org');
  perform pg_temp.lk('T-S6', 'an unknown key is refused',
    pg_temp.keys('{"rules":[{"colour":"red"}]}'), 'ERR:%invalid_filter:colour%');
  perform pg_temp.lk('T-S6', 'a bad stopped_at is refused',
    pg_temp.keys('{"rules":[{"stopped_at":"Phone Step"}]}'), 'ERR:%invalid_filter:stopped_at%');
  perform pg_temp.lk('T-S6', 'a bad language is refused',
    pg_temp.keys('{"rules":[{"language":"english"}]}'), 'ERR:%invalid_filter:language%');
end;
$t$;

-- ───────────────────────────── T-S7 upcoming_ticket ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('T-S7', 'no account + upcoming: the future buyer (email) and the holder (holder email)',
    pg_temp.keys('{"rules":[{"track":"no_account_buyers","upcoming_ticket":"yes"}]}'),
    't4959-fut@mingla-fixture.org,t4959-holder@mingla-fixture.org');
  perform pg_temp.chk('T-S7', 'no account + no upcoming: past, cancelled, void and the gift buyer',
    pg_temp.keys('{"rules":[{"track":"no_account_buyers","upcoming_ticket":"no"}]}'),
    't4959-canc@mingla-fixture.org,t4959-gift@mingla-fixture.org,t4959-past@mingla-fixture.org,t4959-void@mingla-fixture.org');
  perform pg_temp.chk('T-S7', 'an account matches by user id',
    pg_temp.keys('{"rules":[{"track":"explorers","upcoming_ticket":"yes"}]}'), 't4959-ex1@mingla-fixture.org');
  perform pg_temp.chk('T-S7', 'an unpaid order is nobody',
    pg_temp.keys('{"rules":[{"search":"t4959-unpaid"}]}'), '');
end;
$t$;

-- ───────────────────────────── T-S8 goal / T-S9 shape ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('T-S8', 'goal rows come back flagged, not removed',
    pg_temp.svc($q$select string_agg(email || ':' || goal_reached, ',' order by email)
                    from public.admin_audience_resolve('{"rules":[{"track":"explorers"}],"goal":{"language":"fr"}}')$q$),
    't4959-ex1@mingla-fixture.org:true,t4959-ex2@mingla-fixture.org:false');
  perform pg_temp.chk('T-S8', 'counts give matched and goal_reached',
    pg_temp.svc($q$select public.admin_audience_match_counts('{"x":{"rules":[{"track":"explorers"}],"goal":{"language":"fr"}}}')::text$q$),
    '{"x": {"matched": 2, "goal_reached": 1}}');
  perform pg_temp.lk('T-S9', 'an empty definition is audience_empty',
    pg_temp.keys('{"rules":[{"track":""}]}'), 'ERR:%audience_empty%');
  perform pg_temp.lk('T-S9', 'a stored definition with nothing in it is audience_empty',
    pg_temp.svc($q$select public.admin_audience_definition_check('{"v":1,"lists":[],"rules":[]}')::text$q$), 'ERR:%audience_empty%');
  perform pg_temp.lk('T-S9', '21 lists are refused',
    pg_temp.svc(format($q$select public.admin_audience_definition_check(%L::jsonb)::text$q$,
      jsonb_build_object('lists', (select jsonb_agg(gen_random_uuid()) from generate_series(1, 21)))::text)),
    'ERR:%audience_definition_invalid:too_many_lists%');
  perform pg_temp.lk('T-S9', 'an unknown top-level key is refused',
    pg_temp.svc($q$select public.admin_audience_definition_check('{"rules":[{"track":"hosts"}],"extra":1}')::text$q$),
    'ERR:%audience_definition_invalid:extra%');
  perform pg_temp.lk('T-S9', 'six rules are refused',
    pg_temp.svc($q$select public.admin_audience_definition_check('{"rules":[{"track":"hosts"},{},{},{},{},{}]}')::text$q$),
    'ERR:%audience_definition_invalid:rules%');
end;
$t$;

-- ───────────────────────────── T-S12 / T-S5 lists ─────────────────────────────
do $t$
declare v_out jsonb; v_list uuid; v_rows jsonb;
begin
  v_rows := '[{"email":"T4959-EX1@mingla-fixture.org"},{"email":"t4959-fut@mingla-fixture.org"},
              {"email":"test.t4959@mingla-fixture.org"},{"email":"nobody-t4959@mingla-fixture.org"},
              {"email":"not-an-email"},{"email":"t4959-ex1@mingla-fixture.org"},{"phone":"+234 (803) 000-0000"},
              {"phone":"08030000000"}]';
  v_out := pg_temp.as_('ada', format('select public.admin_audience_list_build(null, '''', ''paste'', null, %L::jsonb)::text', v_rows))::jsonb;
  perform pg_temp.chk('T-S12', 'a dry run counts',
    format('%s/%s/%s/%s/%s', v_out ->> 'rows_total', v_out ->> 'matched', v_out ->> 'not_found', v_out ->> 'invalid', v_out ->> 'duplicate'),
    '8/3/2/2/1');
  perform pg_temp.chk('T-S12', 'a dry run writes nothing', (select count(*)::text from public.admin_audience_lists), '0');
  perform pg_temp.chk('T-S12', 'a dry run lists the unmatched rows with their reason',
    (select string_agg((x ->> 'row_no') || ':' || (x ->> 'status'), ',') from jsonb_array_elements(v_out -> 'unmatched_rows') x),
    '4:not_found,5:invalid,7:not_found,8:invalid');
  perform pg_temp.lk('T-S12', '5,001 pasted rows are refused',
    pg_temp.as_('ada', format('select public.admin_audience_list_build(null, ''Big'', ''paste'', null, %L::jsonb)::text',
      (select jsonb_agg(jsonb_build_object('email', 'p' || g || '@mingla-fixture.org')) from generate_series(1, 5001) g)::text)),
    'ERR:%list_too_large%');
  perform pg_temp.lk('T-S12', 'a growth teammate cannot build a list',
    pg_temp.as_('kemi', format('select public.admin_audience_list_build(null, ''X'', ''paste'', null, %L::jsonb, false)::text', v_rows)),
    'ERR:42501:not_authorized%');

  v_out := pg_temp.as_('ada', format('select public.admin_audience_list_build(null, ''Lagos pop-up'', ''paste'', null, %L::jsonb, false)::text', v_rows))::jsonb;
  v_list := (v_out -> 'list' ->> 'id')::uuid;
  insert into tx_ids (k, id, n) values ('list', v_list, 1);
  perform pg_temp.chk('T-S5', 'the list is saved as revision 1', (select revision::text from public.admin_audience_lists where id = v_list), '1');
  perform pg_temp.chk('T-S5', 'every row is kept, unmatched ones too',
    (select string_agg(status, ',' order by row_no) from public.admin_audience_list_members where list_id = v_list),
    'matched,matched,matched,not_found,invalid,duplicate,not_found,invalid');
  perform pg_temp.chk('T-S5', 'the build is in the audit log',
    (select count(*)::text from public.admin_audit_log where target_id = v_list::text and action = 'email_list_build'), '1');
  -- Resolve: only People rows; the staff member comes back flagged internal (the edge counts and drops them).
  perform pg_temp.chk('T-S5', 'resolve returns only matched People rows, staff included and flagged',
    pg_temp.svc(format($q$select string_agg(email || ':' || is_internal, ',' order by email)
                          from public.admin_audience_resolve('{"lists":[{"id":"%s","revision":1}]}')$q$, v_list)),
    't4959-ex1@mingla-fixture.org:false,t4959-fut@mingla-fixture.org:false,test.t4959@mingla-fixture.org:true');
  perform pg_temp.chk('T-S5', 'a rule on a list keeps staff when it has no track',
    pg_temp.svc(format($q$select string_agg(email, ',' order by email)
                          from public.admin_audience_resolve('{"lists":[{"id":"%s","revision":1}],"rules":[{"language":"en"}]}')$q$, v_list)),
    'test.t4959@mingla-fixture.org');
  perform pg_temp.chk('T-S5', 'list stats count the rows never sent',
    pg_temp.svc(format($q$select public.admin_audience_list_stats('{"%s": 1}')::text$q$, v_list)),
    format('{"%s": {"invalid": 2, "duplicate": 1, "not_found": 2}}', v_list));
  perform pg_temp.chk('T-S5', 'show the unmatched rows',
    pg_temp.as_('ada', format($q$select (select string_agg(x ->> 'email', ',') from jsonb_array_elements(public.admin_audience_list_rows(%L, 'not_found') -> 'rows') x)$q$, v_list)),
    'nobody-t4959@mingla-fixture.org');
  perform pg_temp.lk('T-S5', 'a growth teammate cannot read list rows',
    pg_temp.as_('kemi', format($q$select public.admin_audience_list_rows(%L, 'matched')::text$q$, v_list)), 'ERR:42501:%');

  -- e: -> u:  the no-account buyer makes an account; the list follows them by email.
  insert into auth.users (id, email, email_confirmed_at, created_at) values ('49590000-0000-4000-c000-000000000020', 't4959-fut@mingla-fixture.org', now(), now());
  insert into public.profiles (id, email, display_name, has_completed_onboarding, created_at) values ('49590000-0000-4000-c000-000000000020', 't4959-fut@mingla-fixture.org', 'Fut', true, now());
  perform pg_temp.chk('T-S5', 're-matched by email after they made an account',
    pg_temp.svc(format($q$select string_agg(person_key, ',' order by person_key)
                          from public.admin_audience_resolve('{"lists":[{"id":"%s","revision":1}]}')
                         where email = 't4959-fut@mingla-fixture.org'$q$, v_list)),
    'u:49590000-0000-4000-c000-000000000020');
  -- Rebuild re-matches the same rows as revision 2.
  v_out := pg_temp.as_('ada', format('select public.admin_audience_list_rebuild(%L, 1)::text', v_list))::jsonb;
  perform pg_temp.chk('T-S5', 'rebuild makes revision 2 and reports the change',
    format('%s %s +%s -%s', v_out -> 'list' ->> 'revision', v_out ->> 'matched', v_out ->> 'added', v_out ->> 'removed'), '2 3 +1 -1');
  perform pg_temp.lk('T-S5', 'a stale rebuild is refused',
    pg_temp.as_('ada', format('select public.admin_audience_list_rebuild(%L, 1)::text', v_list)), 'ERR:PT409:stale_revision%');
  perform pg_temp.chk('T-S5', 'revision 1 members are kept',
    (select count(*)::text from public.admin_audience_list_members where list_id = v_list and revision = 1), '8');
end;
$t$;

-- ───────────────────────────── T-S2 history / T-S9 exclude ─────────────────────────────
do $t$
declare v_list uuid := (select id from tx_ids where k = 'list'); v_list2 uuid; v_aud jsonb; v_id uuid; v_out text;
begin
  -- A second list holding ex1 only, used as the exclude list.
  v_list2 := (pg_temp.as_('ada', $q$select public.admin_audience_list_build(null, 'Exclude me', 'csv', 'x.csv', '[{"email":"t4959-ex1@mingla-fixture.org"}]', false)::text$q$)::jsonb -> 'list' ->> 'id')::uuid;
  perform pg_temp.chk('T-S9', 'exclude lists remove their members',
    pg_temp.svc(format($q$select string_agg(email, ',' order by email) from public.admin_audience_resolve(
      '{"lists":[{"id":"%s","revision":2}],"exclude_lists":[{"id":"%s","revision":1}]}')$q$, v_list, v_list2)),
    't4959-fut@mingla-fixture.org,test.t4959@mingla-fixture.org');
  perform pg_temp.chk('T-S9', 'counts honour exclude lists in one read',
    pg_temp.svc(format($q$select public.admin_audience_match_counts('{"a":{"lists":[{"id":"%s","revision":2}],"exclude_lists":[{"id":"%s","revision":1}]},"b":{"lists":[{"id":"%s","revision":1}]}}')::text$q$, v_list, v_list2, v_list2)),
    '{"a": {"matched": 2, "goal_reached": 0}, "b": {"matched": 1, "goal_reached": 0}}');

  -- Create, edit, archive, unarchive, restore.
  v_aud := pg_temp.save('ada', null, null, jsonb_build_object('kind', 'audience', 'name', 'Lantern Room reminder',
             'definition', jsonb_build_object('lists', jsonb_build_array(v_list), 'exclude_lists', jsonb_build_array(v_list2)),
             'goal', jsonb_build_object('signed_up', 'yes')))::jsonb;
  v_id := (v_aud ->> 'id')::uuid;
  perform pg_temp.chk('T-S2', 'create is revision 1', v_aud ->> 'revision', '1');
  perform pg_temp.lk('T-S2', 'the same name again is name_taken',
    pg_temp.save('bola', null, null, '{"kind":"audience","name":"lantern room REMINDER","definition":{"rules":[{"track":"hosts"}]}}'), 'ERR:23505:name_taken%');
  v_out := pg_temp.save('bola', v_id, 1, jsonb_build_object('name', 'Lantern Room reminder', 'description', 'Edited',
             'definition', jsonb_build_object('lists', jsonb_build_array(v_list)), 'goal', jsonb_build_object('signed_up', 'yes')));
  perform pg_temp.chk('T-S2', 'edit makes revision 2', (v_out::jsonb ->> 'revision'), '2');
  perform pg_temp.lk('T-S2', 'a save against revision 1 is stale and names who changed it',
    pg_temp.save('ada', v_id, 1, '{"name":"Mine","definition":{"rules":[{"track":"hosts"}]}}'), 'ERR:PT409:stale_revision%');
  perform pg_temp.lk('T-S2', 'archiving a list in use is refused with the audience name',
    pg_temp.as_('ada', format('select public.admin_audience_list_archive(%L, true)::text', v_list)), 'ERR:22023:list_in_use: Lantern Room reminder%');
  v_out := pg_temp.as_('ada', format('select public.admin_audience_archive(%L, 2, true)::text', v_id));
  perform pg_temp.chk('T-S2', 'archive makes revision 3', (v_out::jsonb ->> 'revision'), '3');
  perform pg_temp.chk('T-S2', 'archived audiences leave the list',
    pg_temp.as_('kemi', format($q$select (public.admin_audiences_list() -> 'audiences')::text like '%%%s%%'$q$, v_id)), 'false');
  perform pg_temp.chk('T-S2', 'an admin sees them in Archived',
    pg_temp.as_('ada', format($q$select (public.admin_audiences_list(true) -> 'audiences')::text like '%%%s%%'$q$, v_id)), 'true');
  perform pg_temp.chk('T-S2', 'a growth teammate gets no archived ones',
    pg_temp.as_('kemi', format($q$select (public.admin_audiences_list(true) -> 'audiences')::text like '%%%s%%'$q$, v_id)), 'false');
  v_out := pg_temp.as_('ada', format('select public.admin_audience_archive(%L, 3, false)::text', v_id));
  perform pg_temp.chk('T-S2', 'unarchive makes revision 4', (v_out::jsonb ->> 'revision'), '4');
  v_out := pg_temp.as_('ada', format('select public.admin_audience_restore(%L, 1, 4)::text', v_id));
  perform pg_temp.chk('T-S2', 'restore makes revision 5 with revision 1''s definition',
    (v_out::jsonb ->> 'revision') || ' ' || (v_out::jsonb -> 'definition' -> 'exclude_lists' ->> 0), '5 ' || v_list2);
  perform pg_temp.chk('T-S2', 'history lists every revision newest first',
    pg_temp.as_('kemi', format($q$select string_agg((x ->> 'revision') || (x ->> 'action'), ',') from jsonb_array_elements(public.admin_audience_history(%L) -> 'revisions') x$q$, v_id)),
    '5restore,4unarchive,3archive,2edit,1create');
  perform pg_temp.chk('T-S2', 'a revision row per change', (select count(*)::text from public.admin_audience_revisions where audience_id = v_id), '5');
  perform pg_temp.chk('T-S2', 'an audit row per change',
    (select string_agg(action, ',' order by created_at, action) from public.admin_audit_log where target_id = v_id::text),
    'email_audience_archive,email_audience_create,email_audience_edit,email_audience_restore,email_audience_unarchive');
  perform pg_temp.chk('T-S2', 'audit metadata names fields, never emails',
    (select count(*)::text from public.admin_audit_log where target_id = v_id::text and metadata::text like '%@%'), '0');
  perform pg_temp.chk('T-S2', 'there is no delete path: no client grant deletes, no function deletes audiences',
    (select count(*)::text from pg_proc p where p.proname like 'admin_audience%' and p.prosrc ~* 'delete\s+from\s+public\.admin_audiences'), '0');
  -- Restoring a revision that names an archived list is refused.
  perform pg_temp.as_('ada', format('select public.admin_audience_archive(%L, 5, true)::text', v_id));
  perform pg_temp.as_('ada', format('select public.admin_audience_list_archive(%L, true)::text', v_list2));
  perform pg_temp.as_('ada', format('select public.admin_audience_archive(%L, 6, false)::text', v_id));
  perform pg_temp.lk('T-S2', 'unarchiving an audience whose list was archived is refused (list_archived)',
    pg_temp.as_('ada', format('select public.admin_audience_archive(%L, 6, false)::text', v_id)), 'ERR:%audience_definition_invalid:list_archived%');
  -- A play needs a group; growth can read history.
  perform pg_temp.lk('T-S2', 'a play with no group is refused',
    pg_temp.save('ada', null, null, '{"kind":"play","name":"No group","definition":{"rules":[{"track":"hosts"}]}}'), 'ERR:%audience_group_invalid%');
  perform pg_temp.chk('T-S2', 'a new group is created once, by name',
    ((pg_temp.as_('ada', $q$select public.admin_play_group_save('Sign-up reminders')::text$q$)::jsonb ->> 'id')
      = (pg_temp.as_('ada', $q$select public.admin_play_group_save('sign-up REMINDERS')::text$q$)::jsonb ->> 'id'))::text, 'true');
end;
$t$;

-- ───────────────────────────── T-S8b counts equal resolve ─────────────────────────────
do $t$
declare v_defs jsonb; v_counts jsonb; v_key text; v_def jsonb; v_resolved text;
begin
  select jsonb_object_agg(a.id, jsonb_build_object('rules', a.definition -> 'rules'))
    into v_defs from public.admin_audiences a where a.built_in;
  v_defs := v_defs
    || '{"exp_goal": {"rules": [{"track": "explorers"}], "goal": {"language": "fr"}}}'::jsonb
    || '{"up": {"rules": [{"track": "no_account_buyers", "upcoming_ticket": "yes"}]}}'::jsonb
    || '{"stop": {"rules": [{"track": "signing_up"}, {"stopped_at": "phone"}]}}'::jsonb;
  v_counts := pg_temp.svc(format($q$select public.admin_audience_match_counts(%L::jsonb)::text$q$, v_defs))::jsonb;
  for v_key, v_def in select key, value from jsonb_each(v_defs) loop
    v_resolved := pg_temp.svc(format($q$select count(*) || '/' || count(*) filter (where goal_reached) from public.admin_audience_resolve(%L::jsonb)$q$, v_def));
    perform pg_temp.chk('T-S8', 'counts equal resolve for ' || v_key,
      (v_counts -> v_key ->> 'matched') || '/' || (v_counts -> v_key ->> 'goal_reached'), v_resolved);
  end loop;
end;
$t$;

-- ───────────────────────────── T-S11 delivery status ─────────────────────────────
do $t$
declare v_campaign uuid;
begin
  insert into public.admin_email_log (subject, body, status, recipient_type, audience, audience_id, audience_revision,
                                      list_revisions, from_key, reply_to)
  values ('T4959', 'Body', 'sending', 'bulk', '{"mode":"audience"}', gen_random_uuid(), 3, '{}'::jsonb, 'mingla', 'noreply@usemingla.com')
  returning id into v_campaign;
  insert into public.admin_email_recipient_deliveries (campaign_id, recipient_email, status) values
    (v_campaign, 'a-t4959@mingla-fixture.org', 'skipped_goal'),
    (v_campaign, 'b-t4959@mingla-fixture.org', 'accepted'),
    (v_campaign, 'c-t4959@mingla-fixture.org', 'skipped_opt_out');
  perform pg_temp.chk('T-S11', 'the summary counts skipped_goal apart from opt-outs',
    pg_temp.svc(format($q$select (s ->> 'skipped_goal') || '/' || (s ->> 'skipped_late') || '/' || (s ->> 'accepted')
                          from public.issue_4419_admin_email_delivery_summary(%L) s$q$, v_campaign)), '1/1/1');
  begin
    insert into public.admin_email_recipient_deliveries (campaign_id, recipient_email, status) values (v_campaign, 'd-t4959@mingla-fixture.org', 'skipped_other');
    perform pg_temp.chk('T-S11', 'skipped_other is refused', 'accepted', 'refused');
  exception when check_violation then
    perform pg_temp.chk('T-S11', 'skipped_other is refused', 'refused', 'refused');
  end;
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
  if v_all < 70 then raise exception '#4959 email audiences implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4959 email audiences implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4959 email audiences implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
