-- Issue #4959: Admin texts (spec §6.1, §9) -- implementor suite.
-- Runs after the full migration chain on PostgreSQL 17. Everything rolls back.
--
-- MINGLA-INVARIANT: I-ADMIN-TEXT-ONCE-PER-CAMPAIGN | issue #4959 | a text campaign holds at most one row per number and per person (UNIQUE (campaign_id, recipient_phone) and (campaign_id, person_key)), and a batch claim never hands out a row whose send may already have reached the provider.
--
--   T-X1  columns and defaults: every existing email row reads channel 'email'; the text shape check.
--   T-X2  delivery CHECKs: status, phone, route, held needs a time, a link route needs an opt-out code.
--   T-X3  once per campaign: the same number twice, the same person twice, refused.
--   T-X4  RLS: an admin reads, a non-admin teammate and anon read nothing, nobody but the service role writes.
--   T-X5  claims: the email drain never claims a text campaign; the text claim never claims an email campaign.
--   T-X6  batch claim: held rows wait for held_until and use no attempt; a stale send that reached the provider is
--         failed outcome_unknown, never claimed again; one that did not goes back to pending.
--   T-X7  create: campaign and recipients in one call; held counted; a bad recipient rolls the whole call back.
--   T-X8  summary: counts by status, failed reasons, by country, actual cost per currency; accepted reads not confirmed.
--   T-X9  the Emails list: channel filter, text counts, email rows unchanged, a text draft (Both, half made) hidden.
--   T-X10 channel_suppressions takes reason admin_text_link; email_templates.channel defaults to email.
--   T-X11 one client key, one campaign: a create replayed with the same key returns the first campaign (D5).
--
-- FAILS-ON-REVERT: without 20290307004959 the table and functions do not exist and every check fails; dropping the
-- admin_text_once_per_number constraint fails T-X3.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_results (seq serial primary key, test text, label text, ok boolean, detail text) on commit drop;
create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('ada',  '49597000-0000-4000-c000-000000000001', 't4959x-ada@mingla-fixture.org'),
  ('kemi', '49597000-0000-4000-c000-000000000002', 't4959x-kemi@mingla-fixture.org'),
  ('ex1',  '49597000-0000-4000-c000-000000000003', 't4959x-ex1@mingla-fixture.org');
insert into auth.users (id, email, email_confirmed_at, created_at) select id, email, now(), now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('t4959x-ada@mingla-fixture.org', 'admin', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at) values ('t4959x-kemi@mingla-fixture.org', 'growth', 'active', now());
insert into public.profiles (id, email, display_name) select id, email, 'T ' || who from tx_people;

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
      return 'ERR:' || sqlstate;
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
    return 'ERR:' || sqlstate;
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

create temp table tx_ids (k text primary key, id uuid) on commit drop;

-- A campaign maker used by several tests: one text campaign with the given recipients, created as the service role.
create function pg_temp.mk(p_key text, p_recipients jsonb, p_status text default 'queued') returns text
language plpgsql as $fn$
declare v_out text;
begin
  v_out := pg_temp.svc(format($q$select public.admin_text_campaign_create(%L::jsonb, %L::jsonb)::text$q$,
    jsonb_build_object('text_body', 'Mingla: hello {first_name}', 'text_max_segments', 1, 'text_encoding', 'gsm7',
                       'audience', jsonb_build_object('mode', 'everyone'), 'status', p_status, 'matched_count', 9,
                       'sent_by', '49597000-0000-4000-c000-000000000001')::text,
    p_recipients::text));
  if v_out like 'ERR:%' then return v_out; end if;
  insert into tx_ids (k, id) values (p_key, (v_out::jsonb ->> 'id')::uuid);
  return v_out;
end;
$fn$;

-- ───────────────────────────── T-X1 columns ─────────────────────────────
do $t$
declare v_email uuid;
begin
  insert into public.admin_email_log (subject, body, recipient_type, status) values ('T4959X email', 'b', 'bulk', 'completed')
  returning id into v_email;
  insert into tx_ids (k, id) values ('email1', v_email);
  perform pg_temp.chk('T-X1', 'an email row reads channel email', (select channel from public.admin_email_log where id = v_email), 'email');
  perform pg_temp.chk('T-X1', 'an email row has held_count 0', (select held_count::text from public.admin_email_log where id = v_email), '0');
  begin
    insert into public.admin_email_log (subject, body, recipient_type, status, channel) values ('x', 'x', 'bulk', 'queued', 'text');
    perform pg_temp.chk('T-X1', 'a text row without its text is refused', 'accepted', 'refused');
  exception when check_violation then
    perform pg_temp.chk('T-X1', 'a text row without its text is refused', 'refused', 'refused');
  end;
  begin
    insert into public.admin_email_log (subject, body, recipient_type, status, channel, text_body, text_max_segments, text_encoding)
    values ('x', 'x', 'bulk', 'queued', 'text', 'Mingla: x', 4, 'gsm7');
    perform pg_temp.chk('T-X1', 'more than 3 texts each is refused', 'accepted', 'refused');
  exception when check_violation then
    perform pg_temp.chk('T-X1', 'more than 3 texts each is refused', 'refused', 'refused');
  end;
  begin
    insert into public.admin_email_log (subject, body, recipient_type, status, channel) values ('x', 'x', 'bulk', 'queued', 'sms');
    perform pg_temp.chk('T-X1', 'an unknown channel is refused', 'accepted', 'refused');
  exception when check_violation then
    perform pg_temp.chk('T-X1', 'an unknown channel is refused', 'refused', 'refused');
  end;
end;
$t$;

-- ───────────────────────────── T-X2 / T-X3 / T-X7 create ─────────────────────────────
do $t$
declare v_out text; v_id uuid;
begin
  v_out := pg_temp.mk('c1', jsonb_build_array(
    jsonb_build_object('person_key', 'u:1', 'profile_id', '49597000-0000-4000-c000-000000000003', 'recipient_phone', '+2348030000001',
                       'country', 'NG', 'route', 'termii', 'optout_code', 'aaaaaaa1', 'personalization', jsonb_build_object('first_name', 'Ada')),
    jsonb_build_object('person_key', 'u:2', 'recipient_phone', '+2348030000002', 'country', 'NG', 'route', 'termii',
                       'optout_code', 'aaaaaaa2', 'held_until', (now() + interval '3 hours')::text),
    jsonb_build_object('person_key', 'u:3', 'recipient_phone', '+12125550103', 'country', 'US', 'route', 'toll_free')
  ));
  perform pg_temp.chk('T-X7', 'create returns 3 recipients', v_out::jsonb ->> 'recipient_count', '3');
  perform pg_temp.chk('T-X7', 'create counts 1 held', v_out::jsonb ->> 'held', '1');
  select id into v_id from tx_ids where k = 'c1';
  perform pg_temp.chk('T-X7', 'the campaign is a text, queued, held_count 1',
    (select channel || '/' || status || '/' || held_count from public.admin_email_log where id = v_id), 'text/queued/1');
  perform pg_temp.chk('T-X7', 'the subject is the first 70 characters of the text',
    (select subject from public.admin_email_log where id = v_id), 'Mingla: hello {first_name}');
  perform pg_temp.chk('T-X7', 'the held row waits until held_until',
    (select (status = 'held' and next_attempt_at = held_until)::text from public.admin_text_recipient_deliveries where campaign_id = v_id and person_key = 'u:2'), 'true');

  -- T-X3: the same number twice (different people) is refused, and the whole create rolls back.
  v_out := pg_temp.mk('dup_phone', jsonb_build_array(
    jsonb_build_object('person_key', 'u:a', 'recipient_phone', '+2348030000009', 'country', 'NG', 'route', 'termii', 'optout_code', 'bbbbbbb1'),
    jsonb_build_object('person_key', 'u:b', 'recipient_phone', '+2348030000009', 'country', 'NG', 'route', 'termii', 'optout_code', 'bbbbbbb2')));
  perform pg_temp.chk('T-X3', 'the same number twice in a campaign is refused', left(v_out, 9), 'ERR:23505');
  perform pg_temp.chk('T-X7', 'a refused create leaves no campaign row',
    (select count(*)::text from public.admin_email_log where text_body = 'Mingla: hello {first_name}'), '1');
  v_out := pg_temp.mk('dup_person', jsonb_build_array(
    jsonb_build_object('person_key', 'u:a', 'recipient_phone', '+2348030000011', 'country', 'NG', 'route', 'termii', 'optout_code', 'bbbbbbb3'),
    jsonb_build_object('person_key', 'u:a', 'recipient_phone', '+2348030000012', 'country', 'NG', 'route', 'termii', 'optout_code', 'bbbbbbb4')));
  perform pg_temp.chk('T-X3', 'the same person twice in a campaign is refused', left(v_out, 9), 'ERR:23505');

  -- T-X2: CHECKs.
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route, optout_code)
    values (v_id, 'u:x', '2348030000013', 'NG', 'termii', 'ccccccc1');
    perform pg_temp.chk('T-X2', 'a number without + is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'a number without + is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route)
    values (v_id, 'u:x', '+447700900001', 'GB', 'marketing');
    perform pg_temp.chk('T-X2', 'a link route without an opt-out code is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'a link route without an opt-out code is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route, status)
    values (v_id, 'u:x', '+12125550199', 'US', 'toll_free', 'held');
    perform pg_temp.chk('T-X2', 'held without a time is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'held without a time is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route, status)
    values (v_id, 'u:x', '+12125550199', 'US', 'toll_free', 'sent');
    perform pg_temp.chk('T-X2', 'an unknown status is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'an unknown status is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route)
    values (v_id, 'u:x', '+12125550199', 'US', 'twilio');
    perform pg_temp.chk('T-X2', 'an unknown route is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'an unknown route is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route, attempts)
    values (v_id, 'u:x', '+12125550199', 'US', 'toll_free', 4);
    perform pg_temp.chk('T-X2', 'more than 3 attempts is refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X2', 'more than 3 attempts is refused', 'refused', 'refused'); end;
  begin
    insert into public.admin_text_recipient_deliveries (campaign_id, person_key, recipient_phone, country, route, optout_code)
    values (v_id, 'u:y', '+2348030000014', 'NG', 'termii', 'aaaaaaa1');
    perform pg_temp.chk('T-X2', 'an opt-out code is unique across campaigns', 'accepted', 'refused');
  exception when unique_violation then perform pg_temp.chk('T-X2', 'an opt-out code is unique across campaigns', 'refused', 'refused'); end;

  v_out := pg_temp.svc($q$select public.admin_text_campaign_create('{"text_body":"Mingla: x","text_max_segments":1,"text_encoding":"gsm7","status":"sending"}'::jsonb, '[{"person_key":"u:q","recipient_phone":"+12125550111","country":"US","route":"toll_free"}]'::jsonb)::text$q$);
  perform pg_temp.chk('T-X7', 'a create can only be queued, scheduled or draft', left(v_out, 9), 'ERR:22023');
  v_out := pg_temp.svc($q$select public.admin_text_campaign_create('{"text_body":"Mingla: x","text_max_segments":1,"text_encoding":"gsm7"}'::jsonb, '[]'::jsonb)::text$q$);
  perform pg_temp.chk('T-X7', 'a create with nobody is refused', left(v_out, 9), 'ERR:22023');
end;
$t$;

-- ───────────────────────────── T-X4 RLS ─────────────────────────────
do $t$
declare v_id uuid;
begin
  select id into v_id from tx_ids where k = 'c1';
  perform pg_temp.chk('T-X4', 'an admin reads the deliveries',
    pg_temp.as_('ada', format('select count(*)::text from public.admin_text_recipient_deliveries where campaign_id = %L', v_id)), '3');
  perform pg_temp.chk('T-X4', 'a growth teammate reads nothing',
    pg_temp.as_('kemi', format('select count(*)::text from public.admin_text_recipient_deliveries where campaign_id = %L', v_id)), '0');
  perform pg_temp.chk('T-X4', 'anon cannot read',
    pg_temp.as_('anon', 'select count(*)::text from public.admin_text_recipient_deliveries'), 'ERR:42501');
  perform pg_temp.chk('T-X4', 'an admin cannot write',
    pg_temp.as_('ada', format($q$with u as (update public.admin_text_recipient_deliveries set status = 'accepted' where campaign_id = %L returning 1) select count(*)::text from u$q$, v_id)), 'ERR:42501');
  perform pg_temp.chk('T-X4', 'an admin cannot create a campaign directly',
    pg_temp.as_('ada', $q$select public.admin_text_campaign_create('{}'::jsonb, '[]'::jsonb)::text$q$), 'ERR:42501');
  perform pg_temp.chk('T-X4', 'an admin cannot claim a batch',
    pg_temp.as_('ada', format('select count(*)::text from public.claim_admin_text_delivery_batch(%L, 10)', v_id)), 'ERR:42501');
  perform pg_temp.chk('T-X4', 'an admin cannot read the summary function',
    pg_temp.as_('ada', format('select public.admin_text_delivery_summary(%L)::text', v_id)), 'ERR:42501');
  perform pg_temp.chk('T-X4', 'the list read stays service-role only',
    pg_temp.as_('ada', $q$select public.issue_4419_admin_email_list('all', null, true, 20, 0)::text$q$), 'ERR:42501');
end;
$t$;

-- ───────────────────────────── T-X5 claims ─────────────────────────────
do $t$
declare v_text uuid; v_email uuid; v_claimed text;
begin
  -- Park every other campaign so only ours can be claimed.
  update public.admin_email_log set status = 'completed' where id not in (select id from tx_ids);
  select id into v_text from tx_ids where k = 'c1';
  insert into public.admin_email_log (subject, body, recipient_type, status) values ('T4959X queued email', 'b', 'bulk', 'queued')
  returning id into v_email;
  v_claimed := pg_temp.svc('select public.claim_due_admin_email_campaign()::text');
  perform pg_temp.chk('T-X5', 'the email drain claims the email', v_claimed, v_email::text);
  v_claimed := pg_temp.svc('select coalesce(public.claim_due_admin_email_campaign()::text, ''none'')');
  perform pg_temp.chk('T-X5', 'the email drain never claims a text campaign', v_claimed, 'none');
  update public.admin_email_log set status = 'queued', processing_started_at = null where id = v_email;
  v_claimed := pg_temp.svc('select public.claim_due_admin_text_campaign()::text');
  perform pg_temp.chk('T-X5', 'the text drain claims the text', v_claimed, v_text::text);
  v_claimed := pg_temp.svc('select coalesce(public.claim_due_admin_text_campaign()::text, ''none'')');
  perform pg_temp.chk('T-X5', 'the text drain never claims an email campaign', v_claimed, 'none');
  update public.admin_email_log set status = 'completed' where id = v_email;
end;
$t$;

-- ───────────────────────────── T-X6 batch claim ─────────────────────────────
do $t$
declare v_id uuid; v_out text;
begin
  select id into v_id from tx_ids where k = 'c1';
  v_out := pg_temp.svc(format($q$select string_agg(person_key, ',' order by person_key) from public.claim_admin_text_delivery_batch(%L, 10)$q$, v_id));
  perform pg_temp.chk('T-X6', 'the held row is not claimed before held_until', v_out, 'u:1,u:3');
  perform pg_temp.chk('T-X6', 'claiming uses no attempt',
    (select string_agg(attempts::text, ',' order by person_key) from public.admin_text_recipient_deliveries where campaign_id = v_id), '0,0,0');
  v_out := pg_temp.svc(format($q$select count(*)::text from public.claim_admin_text_delivery_batch(%L, 10)$q$, v_id));
  perform pg_temp.chk('T-X6', 'a row being sent is not claimed again', v_out, '0');

  -- u:1 reached the provider then went quiet; u:3 never got there. Both are stale.
  update public.admin_text_recipient_deliveries set provider_attempted_at = now() - interval '20 minutes',
         last_attempt_at = now() - interval '20 minutes' where campaign_id = v_id and person_key = 'u:1';
  update public.admin_text_recipient_deliveries set last_attempt_at = now() - interval '20 minutes'
   where campaign_id = v_id and person_key = 'u:3';
  v_out := pg_temp.svc(format($q$select coalesce(string_agg(person_key, ',' order by person_key), 'none') from public.claim_admin_text_delivery_batch(%L, 10)$q$, v_id));
  perform pg_temp.chk('T-X6', 'a stale row that never reached the provider is claimed again; the other is not', v_out, 'u:3');
  perform pg_temp.chk('T-X6', 'a stale row that may have reached the provider is failed outcome_unknown',
    (select status || '/' || failed_reason from public.admin_text_recipient_deliveries where campaign_id = v_id and person_key = 'u:1'), 'failed/outcome_unknown');

  -- The held row becomes due.
  update public.admin_text_recipient_deliveries set held_until = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute'
   where campaign_id = v_id and person_key = 'u:2';
  v_out := pg_temp.svc(format($q$select coalesce(string_agg(person_key, ','), 'none') from public.claim_admin_text_delivery_batch(%L, 10)$q$, v_id));
  perform pg_temp.chk('T-X6', 'a held row is claimed once its time has come', v_out, 'u:2');
  update public.admin_text_recipient_deliveries set status = 'pending', attempts = 3 where campaign_id = v_id and person_key = 'u:2';
  v_out := pg_temp.svc(format($q$select count(*)::text from public.claim_admin_text_delivery_batch(%L, 10)$q$, v_id));
  perform pg_temp.chk('T-X6', 'a row out of tries is never claimed', v_out, '0');
end;
$t$;

-- ───────────────────────────── T-X8 summary ─────────────────────────────
do $t$
declare v_id uuid; v_sum jsonb;
begin
  select id into v_id from tx_ids where k = 'c1';
  update public.admin_text_recipient_deliveries set status = 'accepted', cost_minor = 500, currency = 'NGN', provider = 'termii', provider_message_id = 'tm-1'
   where campaign_id = v_id and person_key = 'u:2';
  update public.admin_text_recipient_deliveries set status = 'delivered', cost_minor = 1, currency = 'USD'
   where campaign_id = v_id and person_key = 'u:3';
  v_sum := pg_temp.svc(format('select public.admin_text_delivery_summary(%L)::text', v_id))::jsonb;
  perform pg_temp.chk('T-X8', 'sent counts accepted and delivered', v_sum ->> 'sent', '2');
  perform pg_temp.chk('T-X8', 'accepted with no report reads not confirmed', v_sum ->> 'not_confirmed', '1');
  perform pg_temp.chk('T-X8', 'delivered', v_sum ->> 'delivered', '1');
  perform pg_temp.chk('T-X8', 'failed', v_sum ->> 'failed', '1');
  perform pg_temp.chk('T-X8', 'failed reasons', v_sum -> 'failed_reasons' -> 0 ->> 'reason', 'outcome_unknown');
  perform pg_temp.chk('T-X8', 'by country: Nigeria first with 2', (v_sum -> 'by_country' -> 0 ->> 'country') || (v_sum -> 'by_country' -> 0 ->> 'total'), 'NG2');
  perform pg_temp.chk('T-X8', 'actual cost per currency, never joined', (v_sum -> 'cost_actual')::text, '[{"minor": 500, "currency": "NGN"}, {"minor": 1, "currency": "USD"}]');
end;
$t$;

-- ───────────────────────────── T-X9 list ─────────────────────────────
do $t$
declare v_all jsonb; v_text jsonb; v_email jsonb; v_row jsonb; v_out text;
begin
  -- A half-made "Both" text (status draft) is not listed.
  v_out := pg_temp.mk('draft1', jsonb_build_array(jsonb_build_object('person_key', 'u:d', 'recipient_phone', '+12125550177', 'country', 'US', 'route', 'toll_free')), 'draft');
  v_all := pg_temp.svc($q$select public.issue_4419_admin_email_list('all', null, true, 100, 0)::text$q$)::jsonb;
  v_text := pg_temp.svc($q$select public.issue_4419_admin_email_list('all', null, true, 100, 0, 'text')::text$q$)::jsonb;
  v_email := pg_temp.svc($q$select public.issue_4419_admin_email_list('all', null, true, 100, 0, 'email')::text$q$)::jsonb;
  perform pg_temp.chk('T-X9', 'the 5-argument call still answers', ((v_all ->> 'total')::int > 0)::text, 'true');
  perform pg_temp.chk('T-X9', 'the text filter lists only texts',
    (select bool_and(r ->> 'channel' = 'text')::text from jsonb_array_elements(v_text -> 'rows') r), 'true');
  perform pg_temp.chk('T-X9', 'the email filter lists only emails',
    (select bool_and(r ->> 'channel' = 'email')::text from jsonb_array_elements(v_email -> 'rows') r), 'true');
  perform pg_temp.chk('T-X9', 'all = email + text',
    ((v_all ->> 'total')::int = (v_text ->> 'total')::int + (v_email ->> 'total')::int)::text, 'true');
  perform pg_temp.chk('T-X9', 'a draft text is never listed',
    (select count(*)::text from jsonb_array_elements(v_all -> 'rows') r where r ->> 'id' = (select id::text from tx_ids where k = 'draft1')), '0');
  select r into v_row from jsonb_array_elements(v_text -> 'rows') r where r ->> 'id' = (select id::text from tx_ids where k = 'c1');
  perform pg_temp.chk('T-X9', 'a text row carries its counts',
    (v_row -> 'text_counts' ->> 'sent') || '/' || (v_row -> 'text_counts' ->> 'failed') || '/' || (v_row -> 'text_counts' ->> 'total'), '2/1/3');
  select r into v_row from jsonb_array_elements(v_all -> 'rows') r where r ->> 'id' = (select id::text from tx_ids where k = 'email1');
  perform pg_temp.chk('T-X9', 'an email row has no text counts and keeps its subject',
    coalesce(v_row ->> 'text_counts', 'null') || '/' || (v_row ->> 'subject'), 'null/T4959X email');
  v_text := pg_temp.svc($q$select public.issue_4419_admin_email_list('all', '%hello%', true, 100, 0, 'text')::text$q$)::jsonb;
  perform pg_temp.chk('T-X9', 'search finds the text by its words', ((v_text ->> 'total')::int >= 1)::text, 'true');
end;
$t$;

-- ───────────────────────────── T-X10 suppression reason, templates ─────────────────────────────
do $t$
begin
  insert into public.channel_suppressions (contact, channel, scope, reason) values ('+2348030000099', 'sms', 'marketing', 'admin_text_link');
  perform pg_temp.chk('T-X10', 'admin_text_link is a suppression reason',
    (select reason from public.channel_suppressions where contact = '+2348030000099'), 'admin_text_link');
  begin
    insert into public.channel_suppressions (contact, channel, scope, reason) values ('+2348030000098', 'sms', 'marketing', 'made_up');
    perform pg_temp.chk('T-X10', 'other reasons are still refused', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X10', 'other reasons are still refused', 'refused', 'refused'); end;
  insert into public.email_templates (name, subject, body) values ('T4959X template', 's', 'b');
  perform pg_temp.chk('T-X10', 'a template defaults to email', (select channel from public.email_templates where name = 'T4959X template'), 'email');
  begin
    insert into public.email_templates (name, subject, body, channel) values ('T4959X bad', '', 'b', 'push');
    perform pg_temp.chk('T-X10', 'a template channel is email or text', 'accepted', 'refused');
  exception when check_violation then perform pg_temp.chk('T-X10', 'a template channel is email or text', 'refused', 'refused'); end;
end;
$t$;

-- ───────────────────────────── T-X11 client key (D5) ─────────────────────────────
do $t$
declare v_a jsonb; v_b jsonb; v_c text;
begin
  v_a := pg_temp.svc($q$select public.admin_text_campaign_create('{"text_body":"Mingla: key","text_max_segments":1,"text_encoding":"gsm7","client_key":"c0ffee00-4959-0000-0000-000000000001"}'::jsonb, '[{"person_key":"u:k1","recipient_phone":"+12125550141","country":"US","route":"toll_free"}]'::jsonb)::text$q$)::jsonb;
  v_b := pg_temp.svc($q$select public.admin_text_campaign_create('{"text_body":"Mingla: key","text_max_segments":1,"text_encoding":"gsm7","client_key":"c0ffee00-4959-0000-0000-000000000001"}'::jsonb, '[{"person_key":"u:k1","recipient_phone":"+12125550141","country":"US","route":"toll_free"},{"person_key":"u:k2","recipient_phone":"+12125550142","country":"US","route":"toll_free"}]'::jsonb)::text$q$)::jsonb;
  perform pg_temp.chk('T-X11', 'the replay returns the first campaign', v_b ->> 'id', v_a ->> 'id');
  perform pg_temp.chk('T-X11', 'the replay says so', v_b ->> 'replayed', 'true');
  perform pg_temp.chk('T-X11', 'one campaign row for the key',
    (select count(*)::text from public.admin_email_log where client_key = 'c0ffee00-4959-0000-0000-000000000001'), '1');
  perform pg_temp.chk('T-X11', 'the replay adds no recipient',
    (select count(*)::text from public.admin_text_recipient_deliveries where campaign_id = (v_a ->> 'id')::uuid), '1');
  begin
    update public.admin_email_log set client_key = 'c0ffee00-4959-0000-0000-000000000001' where id = (select id from tx_ids where k = 'c1');
    perform pg_temp.chk('T-X11', 'a key is unique', 'accepted', 'refused');
  exception when unique_violation then perform pg_temp.chk('T-X11', 'a key is unique', 'refused', 'refused'); end;
  v_c := pg_temp.svc($q$select public.admin_text_campaign_create('{"text_body":"Mingla: key","text_max_segments":1,"text_encoding":"gsm7","client_key":"bad key!"}'::jsonb, '[{"person_key":"u:k3","recipient_phone":"+12125550143","country":"US","route":"toll_free"}]'::jsonb)::text$q$);
  perform pg_temp.chk('T-X11', 'a malformed key is refused', left(v_c, 9), 'ERR:23514');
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
  if v_all < 45 then raise exception '#4959 admin texts implementor recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4959 admin texts implementor: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4959 admin texts implementor: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
