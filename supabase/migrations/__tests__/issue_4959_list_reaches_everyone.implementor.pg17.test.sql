-- Issue #4959: an uploaded list reaches everyone on it -- implementor suite (20290312004959).
-- Runs after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4959-LIST-REACHES-EVERYONE | issue #4959 | every valid email on an uploaded list that matched
--   nobody becomes a lead (source admin_list, its lead_events row pointing at the list row) and is matched on the list,
--   so the list send reaches them; admin_audience_resolve flags list people from_list (the edge skips the
--   marketing-agreement check for them only).
-- MINGLA-INVARIANT: I-4959-LIST-STILL-BLOCKED | issue #4959 | admin_email_blocked_emails returns Do not contact and
--   Warm intro only cards and past permanent bounces and spam complaints (never a soft bounce); the upload review
--   leaves out unsubscribed, those, invalid, duplicate, phone-only and staff/test rows.
-- MINGLA-INVARIANT: I-4959-ONE-CARD-PER-PERSON | issue #4959 | a list row makes a card only when no live card in the
--   pipeline holds its email or phone; a matched card gets one note; a rebuild makes no second lead, card or note; at
--   most 2,000 new cards per upload; the link is a card_links row (leads.crm_record_id is its mirror).
-- I-4959-LIST-NEVER-WIDENS is retired by this migration (Seth, 21 Dec 2026).
--
--   L-1  dry run: the review counts every bucket (already in People with a card, too) and writes nothing.
--   L-2  real build saves rows with name, last name, business; nothing is added until add_people runs.
--   L-3  add_people: leads, events, cards (made / linked / noted / test), names, owner, source outreach, card_links;
--        admin_audience_list_finish refreshes the People rows.
--   L-4  a rebuild adds no second lead, card, event or note.
--   L-5  the 2,000 card cap.
--   L-6  resolve flags from_list; a play without lists is not from_list.
--   L-7  admin_email_blocked_emails reasons; service role only.
--   L-8  card links stay in step: no drift; lead_recompute keeps the name; creators pipeline gets ugc_one_off.
--   L-9  a People / Email filter naming the upload applies list rules: can receive = the review's will receive,
--        admin_people_filter and a play rule on the upload are from_list; with no upload consent still applies.
-- MINGLA-INVARIANT: I-4959-UPLOAD-FILTER-LIST-RULES | issue #4959 | a filter naming uploaded lists (upload key) lifts
--   only the marketing-agreement gate for the people on them (admin_people_can_email): People's can receive, its Can
--   be emailed chip, admin_people_filter.from_list (Email's People-filter send) and admin_audience_resolve.from_list
--   (a play rule on the upload) all count the review's will receive; a filter without upload still applies consent.
--
-- FAILS-ON-REVERT: without 20290312004959 admin_audience_list_add_people, admin_email_blocked_emails and the new
-- columns do not exist and every check fails.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada', '49591000-0000-4000-c000-000000000001', 'l4959-ada@mingla-fixture.org'),
  ('ex1', '49591000-0000-4000-c000-000000000002', 'l4959-ex1@mingla-fixture.org');
insert into auth.users (id, email, email_confirmed_at, created_at) select id, email, now(), now() - interval '40 days' from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('l4959-ada@mingla-fixture.org', 'admin', 'active', now());
insert into public.profiles (id, email, display_name, has_completed_onboarding, created_at)
values ('49591000-0000-4000-c000-000000000002', 'l4959-ex1@mingla-fixture.org', 'Ex One', true, now() - interval '40 days');

create temp table tx_ids (k text primary key, id uuid, n integer, t text) on commit drop;

create function pg_temp.as_(p_who text, p_sql text) returns text
language plpgsql as $fn$
declare v_id uuid; v_email text; v_out text;
begin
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
-- A JSON answer, or {"error": ...} so a failure shows in the report instead of stopping it.
create function pg_temp.j(p text) returns jsonb
language sql as $fn$ select case when p like 'ERR:%' then jsonb_build_object('error', p) else p::jsonb end $fn$;
-- One batch of add_people as the uploader (each call is its own statement, as from Admin).
create function pg_temp.add(p_list uuid, p_rev integer) returns jsonb
language sql as $fn$
  select pg_temp.j(pg_temp.as_('ada', format('select public.admin_audience_list_add_people(%L, %s, 250)::text', p_list, p_rev)))
$fn$;

-- Cards already in the Hosts pipeline: C1 holds ex1's email; C2 holds a phone (and names a person); C3 is Do not
-- contact; C4 is Warm intro only.
do $f$
declare v jsonb;
begin
  v := public.crm_record_create_core('hosts', '{"name":"Ex One Card","contact":"l4959-ex1@mingla-fixture.org","channel":"email","source":"outreach","identifiers":[{"kind":"email","value":"l4959-ex1@mingla-fixture.org"}]}', 'l4959-ada@mingla-fixture.org', null);
  insert into tx_ids (k, id) values ('c1', (v -> 'record' ->> 'id')::uuid);
  v := public.crm_record_create_core('hosts', '{"name":"Funmi Ojo","contact":"+2348031112222","channel":"whatsapp","source":"outreach","identifiers":[{"kind":"phone","value":"+2348031112222"}]}', 'l4959-ada@mingla-fixture.org', null);
  insert into tx_ids (k, id) values ('c2', (v -> 'record' ->> 'id')::uuid);
  v := public.crm_record_create_core('hosts', '{"name":"Ama Mensah","contact":"l4959-dnc@mingla-fixture.org","channel":"email","source":"outreach","identifiers":[{"kind":"email","value":"l4959-dnc@mingla-fixture.org"}]}', 'l4959-ada@mingla-fixture.org', null);
  insert into tx_ids (k, id) values ('c3', (v -> 'record' ->> 'id')::uuid);
  v := public.crm_record_create_core('hosts', '{"name":"Sam Patel","contact":"l4959-warm@mingla-fixture.org","channel":"email","source":"outreach","identifiers":[{"kind":"email","value":"l4959-warm@mingla-fixture.org"}]}', 'l4959-ada@mingla-fixture.org', null);
  insert into tx_ids (k, id) values ('c4', (v -> 'record' ->> 'id')::uuid);
end;
$f$;
update public.crm_records set contact_rule = 'do_not_contact', contact_rule_reason = 'Asked us to stop', contact_rule_by = 'l4959-ada@mingla-fixture.org', contact_rule_at = now()
 where id = (select id from tx_ids where k = 'c3');
update public.crm_records set contact_rule = 'warm_intro_only', contact_rule_reason = 'Friend of Seth', contact_rule_by = 'l4959-ada@mingla-fixture.org', contact_rule_at = now()
 where id = (select id from tx_ids where k = 'c4');
-- Past events: a permanent bounce, a soft bounce, a complaint; and one unsubscribe.
insert into public.marketing_email_events (svix_id, event_type, payload) values
  ('l4959-1', 'email.bounced', '{"data":{"to":["L4959-Bounce@mingla-fixture.org"],"bounce":{"type":"Permanent"}}}'),
  ('l4959-2', 'email.bounced', '{"data":{"to":["l4959-soft@mingla-fixture.org"],"bounce":{"type":"Transient"}}}'),
  ('l4959-3', 'email.complained', '{"data":{"to":"l4959-spam@mingla-fixture.org"}}');
insert into public.channel_suppressions (contact, channel, scope, reason) values ('l4959-unsub@mingla-fixture.org', 'email', 'marketing', 'unsubscribe');

create temp table tx_rows (rows jsonb) on commit drop;
insert into tx_rows values ('[
  {"email":"l4959-ex1@mingla-fixture.org"},
  {"email":"L4959-New1@mingla-fixture.org","first_name":"Tunde","last_name":"Bakare","business":"Bakare Live","phone":"+234 803 555 0101"},
  {"email":"l4959-byphone@mingla-fixture.org","phone":"+2348031112222"},
  {"email":"l4959-dnc@mingla-fixture.org","first_name":"Ama"},
  {"email":"l4959-warm@mingla-fixture.org"},
  {"email":"l4959-bounce@mingla-fixture.org"},
  {"email":"l4959-spam@mingla-fixture.org"},
  {"email":"l4959-unsub@mingla-fixture.org"},
  {"email":"l4959-soft@mingla-fixture.org","business":"Soft Bounce Bar"},
  {"email":"test.l4959@mingla-fixture.org"},
  {"email":"nope"},
  {"email":"l4959-new1@mingla-fixture.org"},
  {"phone":"+2348099990000"}
]');

-- ───────────────────────────── L-1 dry run ─────────────────────────────
do $t$
declare v jsonb;
begin
  v := pg_temp.j(pg_temp.as_('ada', format('select public.admin_audience_list_build(null, '''', ''csv'', ''g.csv'', %L::jsonb)::text',
                                 (select rows from tx_rows))));
  perform pg_temp.chk('L-1', 'the review: who gets it', format('%s = %s already + %s new',
      v -> 'review' ->> 'gets_email', v -> 'review' ->> 'already_in_people', v -> 'review' ->> 'new_people'), '4 = 1 already + 3 new');
  insert into tx_ids (k, n) values ('review_gets', (v -> 'review' ->> 'gets_email')::integer);
  -- Found in the browser: the "already in People" line claimed a note for each of them. It now says how many of THEM
  -- have a card (ex1's card C1), never the cards line's total (which also counts new people matched by phone).
  perform pg_temp.chk('L-1', 'the review: already in People with a card that gets a note',
    format('%s of %s (all notes %s)', v -> 'review' ->> 'already_card_noted', v -> 'review' ->> 'already_in_people',
           v -> 'review' -> 'cards' ->> 'noted'), '1 of 1 (all notes 4)');
  perform pg_temp.chk('L-1', 'the review: left out, by reason', (v -> 'review' -> 'left_out')::text,
    '{"bounced": 2, "invalid": 1, "duplicate": 1, "phone_only": 1, "staff_test": 1, "contact_rule": 2, "unsubscribed": 1}');
  perform pg_temp.chk('L-1', 'the review: cards made, noted, over the cap',
    format('%s/%s/%s', v -> 'review' -> 'cards' ->> 'made', v -> 'review' -> 'cards' ->> 'noted', v -> 'review' -> 'cards' ->> 'over_cap'),
    '5/4/0');
  perform pg_temp.chk('L-1', 'every valid unmatched email is a person to add', v -> 'review' ->> 'people_added', '9');
  perform pg_temp.chk('L-1', 'a dry run writes nothing',
    (select count(*)::text from public.admin_audience_lists where name = 'General (Host)') || '/' ||
    (select count(*)::text from public.leads where email_key like 'l4959-%'), '0/0');
  perform pg_temp.lk('L-1', 'an unknown pipeline is refused',
    pg_temp.as_('ada', format('select public.admin_audience_list_build(null, ''x'', ''csv'', null, %L::jsonb, true, ''host'', ''locals'')::text',
                              (select rows from tx_rows))), 'ERR:22023:list_pipeline_invalid%');
end;
$t$;

-- ───────────────────────────── L-2 real build ─────────────────────────────
do $t$
declare v jsonb; v_list uuid;
begin
  v := pg_temp.j(pg_temp.as_('ada', format('select public.admin_audience_list_build(null, ''General (Host)'', ''csv'', ''g.csv'', %L::jsonb, false, ''host'', ''hosts'')::text',
                                 (select rows from tx_rows))));
  v_list := (v -> 'list' ->> 'id')::uuid;
  insert into tx_ids (k, id, n) values ('list', v_list, 1);
  perform pg_temp.chk('L-2', 'the list keeps who, pipeline, card owner and what is left to add',
    format('%s/%s/%s/%s', v -> 'list' ->> 'lead_label', v -> 'list' ->> 'crm_pipeline', v -> 'list' ->> 'card_owner', v -> 'list' ->> 'to_add'),
    'host/hosts/l4959-ada@mingla-fixture.org/10');
  perform pg_temp.chk('L-2', 'the file''s last name and business are kept on the row',
    (select input_first_name || ' ' || input_last_name || ' · ' || input_business from public.admin_audience_list_members
      where list_id = v_list and row_no = 2), 'Tunde Bakare · Bakare Live');
  perform pg_temp.chk('L-2', 'every row has its own id', (select count(distinct id)::text from public.admin_audience_list_members where list_id = v_list), '13');
  perform pg_temp.chk('L-2', 'nothing is added before add_people',
    (select count(*)::text from public.leads where email_key like 'l4959-%'), '0');
end;
$t$;

-- ───────────────────────────── L-3 add people ─────────────────────────────
insert into tx_ids (k, t) select 'first_batch', pg_temp.add((select id from tx_ids where k = 'list'), 1)::text;
do $t$
declare v jsonb := (select t from tx_ids where k = 'first_batch')::jsonb; v_list uuid := (select id from tx_ids where k = 'list'); v_lead public.leads; v_card public.crm_records;
begin
  perform pg_temp.chk('L-3', 'one batch adds the whole list', format('%s done, %s left, %s failed', v ->> 'done', v ->> 'remaining', v ->> 'failed_total'),
    '10 done, 0 left, 0 failed');
  perform pg_temp.chk('L-3', 'what each row did',
    (select string_agg(row_no || ':' || status || ':' || coalesce(card_action, '-'), ',' order by row_no)
       from public.admin_audience_list_members where list_id = v_list),
    '1:matched:noted,2:matched:made,3:matched:linked,4:matched:linked,5:matched:linked,6:matched:made,7:matched:made,'
    '8:matched:made,9:matched:made,10:matched:test,11:invalid:none,12:duplicate:none,13:not_found:none');
  perform pg_temp.chk('L-3', 'list counts follow (phone-only stays not in People)',
    (select matched || '/' || not_found || '/' || added from public.admin_audience_lists where id = v_list), '10/1/9');
  perform pg_temp.chk('L-3', 'nine new leads, each from this list',
    (select count(*)::text from public.leads l where 'admin_list' = any (l.sources)
        and exists (select 1 from public.lead_events e join public.admin_audience_list_members m on m.id = e.source_id
                     where e.lead_id = l.id and e.source_table = 'admin_audience_list_members' and m.list_id = v_list)), '9');
  select * into v_lead from public.leads where email_key = 'l4959-new1@mingla-fixture.org';
  select * into v_card from public.crm_records where id = v_lead.crm_record_id;
  perform pg_temp.chk('L-3', 'the lead carries the name, label and card',
    format('%s|%s|%s|%s|%s', v_lead.name, v_lead.primary_label, v_lead.sources, v_lead.crm_pipeline, v_lead.marketing_consent),
    'Tunde Bakare|host|{admin_list}|hosts|f');
  perform pg_temp.chk('L-3', 'the made card: outreach, owner the uploader, business, community_host, first stage',
    format('%s|%s|%s|%s|%s|%s', v_card.name, v_card.source, v_card.business_name, v_card.icp, v_card.pipeline,
           (select string_agg(owner_email, ',') from public.crm_record_owners where record_id = v_card.id)),
    'Tunde Bakare|outreach|Bakare Live|community_host|hosts|l4959-ada@mingla-fixture.org');
  perform pg_temp.chk('L-3', 'the card holds the email and the phone',
    (select string_agg(kind || '=' || value_key, ',' order by kind) from public.crm_record_identifiers where record_id = v_card.id),
    'email=l4959-new1@mingla-fixture.org,phone=+2348035550101');
  perform pg_temp.chk('L-3', 'the made card is linked through card_links (made)',
    (select state || ':' || matched_on from public.card_links l join public.admin_audience_list_members m on m.id = l.source_id
      where l.source_table = 'admin_audience_list_members' and m.list_id = v_list and m.row_no = 2), 'on_card:made');
  perform pg_temp.chk('L-3', 'a row with no name takes the name of the card its phone matched',
    (select name || ':' || (crm_record_id = (select id from tx_ids where k = 'c2'))::text from public.leads where email_key = 'l4959-byphone@mingla-fixture.org'),
    'Funmi Ojo:true');
  perform pg_temp.chk('L-3', 'a matched card gets one note and no second card',
    (select count(*)::text from public.crm_activity where record_id = (select id from tx_ids where k = 'c2') and via = 'email-list') || '/' ||
    (select count(*)::text from public.crm_records r join public.crm_record_identifiers i on i.record_id = r.id
      where i.kind = 'phone' and i.value_key = '+2348031112222' and r.deleted_at is null), '1/1');
  perform pg_temp.chk('L-3', 'already in People: their card gets the note',
    (select body from public.crm_activity where record_id = (select id from tx_ids where k = 'c1') and via = 'email-list'),
    format('On the list "General (Host)", uploaded by %s on %s.', coalesce(public.ops_name('l4959-ada@mingla-fixture.org'), 'l4959-ada@mingla-fixture.org'),
           to_char((select built_at from public.admin_audience_lists where id = v_list) at time zone 'UTC', 'DD Mon YYYY')));
  perform pg_temp.chk('L-3', 'a Do not contact card is linked and noted, never a second card',
    (select (crm_record_id = (select id from tx_ids where k = 'c3'))::text from public.leads where email_key = 'l4959-dnc@mingla-fixture.org'), 'true');
  perform pg_temp.chk('L-3', 'staff/test rows become a test lead with no card',
    (select is_test::text || ':' || coalesce(crm_record_id::text, 'no card') from public.leads where email_key = 'test.l4959@mingla-fixture.org'), 'true:no card');
  perform pg_temp.chk('L-3', 'a business with no name titles the card by the business',
    (select r.name || ':' || r.person_known from public.leads l join public.crm_records r on r.id = l.crm_record_id
      where l.email_key = 'l4959-soft@mingla-fixture.org'), 'Soft Bounce Bar:false');
  perform pg_temp.chk('L-3', 'no name and no business: the card is titled by the email',
    (select r.name from public.leads l join public.crm_records r on r.id = l.crm_record_id where l.email_key = 'l4959-bounce@mingla-fixture.org'),
    'l4959-bounce@mingla-fixture.org');
  perform pg_temp.chk('L-3', 'the phone is kept with the person (list row) and on the card',
    (select m.input_phone from public.lead_events e join public.admin_audience_list_members m on m.id = e.source_id
      where e.lead_id = v_lead.id), '+234 803 555 0101');
  perform pg_temp.chk('L-3', 'the people are on the list for the send (person_key e:)',
    (select person_key from public.admin_audience_list_members where list_id = v_list and row_no = 2), 'e:l4959-new1@mingla-fixture.org');
  perform pg_temp.chk('L-3', 'finishing refreshes People once, so the send sees the new people now',
    pg_temp.j(pg_temp.as_('ada', format('select public.admin_audience_list_finish(%L)::text', v_list))) ->> 'refreshed', 'true');
  perform pg_temp.chk('L-3', 'cards from a list are not graded product cards (no card_made_graded error at commit)',
    (select count(*)::text from public.crm_records where source = 'outreach' and source_detail ->> 'list_id' = v_list::text), '5');
end;
$t$;
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── L-4 rebuild ─────────────────────────────
do $t$
declare v jsonb; v_list uuid := (select id from tx_ids where k = 'list');
begin
  insert into tx_ids (k, n) values ('before', (select count(*) from public.lead_events where source_table = 'admin_audience_list_members'));
  insert into tx_ids (k, n) values ('cards', (select count(*) from public.crm_records where deleted_at is null));
  insert into tx_ids (k, n) values ('notes', (select count(*) from public.crm_activity where via = 'email-list'));
  v := pg_temp.j(pg_temp.as_('ada', format('select public.admin_audience_list_rebuild(%L, 1)::text', v_list)));
  perform pg_temp.chk('L-4', 'rebuild queues the rows again', coalesce(v -> 'list' ->> 'revision', v::text), '2');
  perform pg_temp.chk('L-4', 'rebuild keeps the file''s details',
    (select input_last_name || '/' || input_business from public.admin_audience_list_members where list_id = v_list and revision = 2 and row_no = 2),
    'Bakare/Bakare Live');
end;
$t$;
insert into tx_ids (k, t) select 'second_batch', pg_temp.add((select id from tx_ids where k = 'list'), 2)::text;
do $t$
declare v jsonb := (select t from tx_ids where k = 'second_batch')::jsonb; v_list uuid := (select id from tx_ids where k = 'list');
begin
  perform pg_temp.chk('L-4', 'the rebuild is added', v ->> 'remaining', '0');
  perform pg_temp.chk('L-4', 'no second lead event, card or note',
    format('%s/%s/%s',
      (select count(*) from public.lead_events where source_table = 'admin_audience_list_members') - (select n from tx_ids where k = 'before'),
      (select count(*) from public.crm_records where deleted_at is null) - (select n from tx_ids where k = 'cards'),
      (select count(*) from public.crm_activity where via = 'email-list') - (select n from tx_ids where k = 'notes')), '0/0/0');
  perform pg_temp.chk('L-4', 'the rebuilt list still reaches the same people',
    (select count(*)::text from public.admin_audience_list_members where list_id = v_list and revision = 2 and status = 'matched'), '10');
  perform pg_temp.chk('L-4', 'one lead per email still', (select count(*)::text from public.leads where email_key = 'l4959-new1@mingla-fixture.org'), '1');
  perform pg_temp.lk('L-4', 'a stale batch is refused',
    pg_temp.as_('ada', format('select public.admin_audience_list_add_people(%L, 1)::text', v_list)), 'ERR:PT409:stale_revision%');
end;
$t$;

-- ───────────────────────────── L-5 the 2,000 card cap ─────────────────────────────
do $t$
declare v jsonb; v_list uuid;
begin
  v := pg_temp.j(pg_temp.as_('ada', $q$select public.admin_audience_list_build(null, 'Cap', 'paste', null,
         '[{"email":"l4959-cap1@mingla-fixture.org"},{"email":"l4959-cap2@mingla-fixture.org"}]', false)::text$q$));
  v_list := (v -> 'list' ->> 'id')::uuid;
  insert into tx_ids (k, id) values ('cap', v_list);
  -- 2,000 cards already made by this upload (rows added before these two).
  insert into public.admin_audience_list_members (list_id, revision, row_no, input_email, status, card_action)
  select v_list, 1, 100 + g, 'l4959-capx' || g || '@mingla-fixture.org', 'matched', 'made' from generate_series(1, 2000) g;
end;
$t$;
insert into tx_ids (k, t) select 'cap_batch', pg_temp.add((select id from tx_ids where k = 'cap'), 1)::text;
do $t$
declare v jsonb := (select t from tx_ids where k = 'cap_batch')::jsonb;
begin
  perform pg_temp.chk('L-5', 'past 2,000 new cards a row still becomes a person, with no card',
    format('%s|%s', v -> 'counts' ->> 'over_cap',
      (select count(*) from public.leads where email_key in ('l4959-cap1@mingla-fixture.org', 'l4959-cap2@mingla-fixture.org') and crm_record_id is null)),
    '2|2');
  perform pg_temp.chk('L-5', 'their link says no card yet',
    (select string_agg(l.state, ',') from public.card_links l join public.admin_audience_list_members m on m.id = l.source_id
      where l.source_table = 'admin_audience_list_members' and m.list_id = (select id from tx_ids where k = 'cap')), 'response_only,response_only');
end;
$t$;

-- ───────────────────────────── L-6 resolve from_list ─────────────────────────────
do $t$
declare v_list uuid := (select id from tx_ids where k = 'list');
begin
  perform pg_temp.chk('L-6', 'list people come back from_list',
    pg_temp.svc(format($q$select string_agg(distinct from_list::text, ',') from public.admin_audience_resolve('{"lists":[{"id":"%s","revision":2}]}')$q$, v_list)),
    'true');
  perform pg_temp.chk('L-6', 'the account on the list is reached',
    pg_temp.svc(format($q$select count(*)::text from public.admin_audience_resolve('{"lists":[{"id":"%s","revision":2}]}') where email = 'l4959-ex1@mingla-fixture.org'$q$, v_list)),
    '1');
  perform pg_temp.chk('L-6', 'a play with no list is not from_list',
    (pg_temp.svc($q$select coalesce(string_agg(distinct from_list::text, ','), 'none') from public.admin_audience_resolve('{"rules":[{"track":"explorers"}]}')$q$)
       in ('false', 'none'))::text, 'true');
end;
$t$;

-- ─────────────── L-9 an upload filter applies list rules (found in the browser, 21 Dec) ───────────────
-- "Add … and continue to send" landed on People filtered by the upload, where "can receive" and Email's People-filter
-- send applied the marketing-agreement check to the list's new people (2 of 20). One rule now (admin_people_can_email):
-- a filter naming the upload counts exactly the review's "will receive"; without it consent still applies.
do $t$
declare v_list uuid := (select id from tx_ids where k = 'list'); v_up text; v jsonb;
begin
  v_up := format('{"upload":["%s"]}', v_list);
  v := pg_temp.j(pg_temp.as_('ada', format('select public.admin_people_page(%L::jsonb, ''joined_at'', ''desc'', 0, 50)::text', v_up)));
  perform pg_temp.chk('L-9', 'People filtered by the upload: can receive equals the review''s will receive',
    format('%s can receive of %s', v ->> 'can_receive', v ->> 'total'),
    format('%s can receive of %s', (select n from tx_ids where k = 'review_gets'), 9));
  perform pg_temp.chk('L-9', 'its rows say Can email for the new people (no marketing-agreement block)',
    (select string_agg(x ->> 'email' || ':' || (x ->> 'email_status'), ',' order by x ->> 'email')
       from jsonb_array_elements(v -> 'rows') x
      where x ->> 'email' in ('l4959-new1@mingla-fixture.org', 'l4959-soft@mingla-fixture.org', 'l4959-unsub@mingla-fixture.org', 'l4959-dnc@mingla-fixture.org')),
    'l4959-dnc@mingla-fixture.org:do_not_contact,l4959-new1@mingla-fixture.org:ok,l4959-soft@mingla-fixture.org:ok,l4959-unsub@mingla-fixture.org:unsubscribed');
  perform pg_temp.chk('L-9', 'the Can be emailed chip under the upload counts the same',
    pg_temp.j(pg_temp.as_('ada', format('select public.admin_people_page(%L::jsonb, ''joined_at'', ''desc'', 0, 1, false)::text',
      format('{"upload":["%s"],"emails_ok":"yes"}', v_list)))) ->> 'total',
    (select n::text from tx_ids where k = 'review_gets'));
  perform pg_temp.chk('L-9', 'Email''s People filter (admin_people_filter): every row on the upload is from_list',
    pg_temp.svc(format('select string_agg(distinct from_list::text, '','') || '':'' || count(*) from public.admin_people_filter(%L::jsonb)', v_up)),
    'true:9');
  perform pg_temp.chk('L-9', 'a play whose rule names the upload is from_list too',
    pg_temp.svc(format($q$select string_agg(distinct from_list::text, ',') from public.admin_audience_resolve('{"rules":[{"upload":["%s"]}]}')$q$, v_list)),
    'true');
  -- The same person with no upload in the filter: consent still applies.
  perform pg_temp.chk('L-9', 'without the upload filter a new list person is not from_list and cannot receive',
    pg_temp.svc($q$select from_list::text || ':' || emails_ok::text from public.admin_people_filter('{"search":"l4959-new1@"}')$q$),
    'false:false');
  perform pg_temp.chk('L-9', 'a normal audience (no upload) still applies consent in can receive',
    pg_temp.j(pg_temp.as_('ada', $q$select public.admin_people_page('{"search":"l4959-new1@"}'::jsonb, 'joined_at', 'desc', 0, 1, false)::text$q$)) ->> 'can_receive',
    '0');
end;
$t$;

-- ───────────────────────────── L-7 blocked addresses ─────────────────────────────
do $t$
begin
  perform pg_temp.chk('L-7', 'blocked: contact rules, permanent bounces and complaints (never a soft bounce)',
    pg_temp.svc($q$select string_agg(email || ':' || reason, ',' order by email) from public.admin_email_blocked_emails() where email like 'l4959-%'$q$),
    'l4959-bounce@mingla-fixture.org:bounced,l4959-dnc@mingla-fixture.org:do_not_contact,l4959-spam@mingla-fixture.org:complained,l4959-warm@mingla-fixture.org:warm_intro_only');
  perform pg_temp.chk('L-7', 'authenticated cannot execute admin_email_blocked_emails',
    has_function_privilege('authenticated', 'public.admin_email_blocked_emails()', 'execute')::text, 'false');
  perform pg_temp.chk('L-7', 'anon cannot execute admin_email_blocked_emails',
    has_function_privilege('anon', 'public.admin_email_blocked_emails()', 'execute')::text, 'false');
  perform pg_temp.chk('L-7', 'nobody calls the core or the router directly',
    (has_function_privilege('authenticated', 'public.admin_email_blocked_core()', 'execute')
     or has_function_privilege('authenticated', 'public.admin_list_route_to_crm(uuid, text)', 'execute')
     or has_function_privilege('service_role', 'public.admin_list_route_to_crm(uuid, text)', 'execute'))::text, 'false');
end;
$t$;

-- ───────────────────────────── L-8 links stay true ─────────────────────────────
do $t$
declare v_lead uuid := (select id from public.leads where email_key = 'l4959-new1@mingla-fixture.org'); v jsonb; v_list uuid;
begin
  perform pg_temp.chk('L-8', 'no drift from list rows',
    (select count(*)::text from jsonb_array_elements(public.card_links_drift(1000) -> 'sample') d where d ->> 'source' = 'admin_audience_list_members'), '0');
  perform public.lead_recompute(v_lead);
  perform pg_temp.chk('L-8', 'lead_recompute keeps the name and the card',
    (select name || ':' || (crm_record_id is not null)::text from public.leads where id = v_lead), 'Tunde Bakare:true');
  -- Creators: ugc_one_off, no business on the card.
  v := pg_temp.j(pg_temp.as_('ada', $q$select public.admin_audience_list_build(null, 'Creators', 'csv', null,
         '[{"email":"l4959-creator@mingla-fixture.org","first_name":"Zee","business":"Zee Studio"}]', false, 'creator', 'creators')::text$q$));
  insert into tx_ids (k, id) values ('creators', (v -> 'list' ->> 'id')::uuid);
end;
$t$;
insert into tx_ids (k, t) select 'creators_batch', pg_temp.add((select id from tx_ids where k = 'creators'), 1)::text;
do $t$
begin
  perform pg_temp.chk('L-8', 'a Creators list makes a ugc_one_off Creators card and a creator lead',
    (select r.pipeline || ':' || r.icp || ':' || coalesce(r.business_name, '-') || ':' || l.primary_label
       from public.leads l join public.crm_records r on r.id = l.crm_record_id where l.email_key = 'l4959-creator@mingla-fixture.org'),
    'creators:ugc_one_off:-:creator');
end;
$t$;
set constraints all immediate;

-- ───────────────────────────── report ─────────────────────────────
do $r$
declare r record; v_fail integer := 0; v_all integer := 0;
begin
  for r in select * from tx_results order by seq loop
    v_all := v_all + 1;
    if r.ok then raise notice 'PASS % %', r.test, r.label;
    else v_fail := v_fail + 1; raise notice 'FAIL % % (%)', r.test, r.label, coalesce(r.detail, ''); end if;
  end loop;
  if v_all < 40 then raise exception '#4959 list reaches everyone implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4959 list reaches everyone implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4959 list reaches everyone implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
