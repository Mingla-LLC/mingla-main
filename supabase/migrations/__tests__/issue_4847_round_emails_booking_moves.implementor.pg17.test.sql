-- Issue #4847 M43 (round emails go by themselves; every booking moves a card to Demo booked) -- implementor suite
-- for 20290115224847_issue_4847_m43_round_emails_booking_moves.sql on the replayed PG17 schema. Everything is
-- rolled back. Fake people (example.test, and fake @usemingla.com senders), the demo brands' names only.
--
-- MINGLA-INVARIANT: I-ROUND-EMAIL-ONCE-PER-ROUND | issue #4847 | at most one round email per card, park round and round; a claimed send is never claimed again.
-- MINGLA-INVARIANT: I-ROUND-EMAIL-ONLY-WHEN-PUBLISHED | issue #4847 | nothing is queued or sent unless the call_round automation has a published version and is on.
-- MINGLA-INVARIANT: I-BOOKING-MOVE-UNDONE-ON-UNLINK | issue #4847 | a stage the booking moved goes back when the booking is unlinked or a merge undo takes it away, and only then.
--
--   DRAFT    the follow-up emails ship as a draft that is not live (six steps round_1..round_6, from the owner); a
--            No answer while it is a draft queues nothing and the round's task says "follow-up emails wait for
--            approval"; Settings says waiting for approval; saving keeps the trigger and the six steps; no second one.
--   PUBLISH  publishing (a person, with a reason) makes a version and switches it on.
--   SEND     a No answer queues round n's email; the runner claims it only in working hours (Mon to Fri 09:00 to
--            18:00 in the card's zone); sent: History, the task says "call logged (no answer) · email sent"; never
--            twice for one round (the same round again, a second finish); the next round supersedes a waiting one.
--   STOPS    no email (the task says so), Do not contact, Warm intro only, unsubscribed, bounced, replied, the stage
--            moved (a demo booked), parked, the owner has no Mingla address, the one more round after a park, the
--            call schedule off, the automation switched off, the runner off; the 6th round's own park does not stop it.
--   CAP      email_cap a day per sender (5 to 200): over it waits for the next working day.
--   HELD     a blank holds it (History once), it is tried again; retry is queued again, failed after 3 tries;
--            a send left "sending" settles from its send key.
--   BOOKED   any link moves a card before Demo booked (History names how); the stage it came from is kept; unlink
--            puts it back (Replied goes to Reaching out); another booked demo holds it; a card that moved on stays;
--            a stage a person set is still refused; undoing a merge that sends the booking back puts the kept card
--            back; a card at Demo held or later gets "Call booked" at the booking time, closed by the call's outcome;
--            a card the guard will not move keeps "Move to Demo booked".
--   READS    people cannot read the round emails or call the runner's functions.
--
-- FAILS-ON-REVERT: without M43 crm_round_emails does not exist and DRAFT fails at the first check.

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '48474300-0000-4000-c000-000000000001', 'seth.m43@example.test'),
  ('bayo', '48474300-0000-4000-c000-000000000002', 'bayo.m43@usemingla.com'),
  ('chidi', '48474300-0000-4000-c000-000000000003', 'chidi.m43@example.test');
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
-- A host card in a stage, owned by someone (or nobody), with an email (or none).
create function pg_temp.card(p_k text, p_name text, p_stage text, p_owner text, p_email text default 'auto') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid(); v_email text := case when p_email = 'auto' then p_k || '.host@m43.example.test' else p_email end;
begin
  insert into tx_ids (k, id) values (p_k, v_id);
  perform set_config('mingla.crm4847_review_restore', case when p_stage in ('meeting', 'onboarded', 'demo_held', 'setup', 'live') then 'on' else '' end, true);
  insert into public.crm_records (id, pipeline, name, stage, due_on, created_by, updated_by)
  values (v_id, 'hosts', p_name, case when p_stage in ('meeting', 'onboarded', 'demo_held', 'setup', 'live') then 'contacted' else p_stage end,
          (now() at time zone 'Africa/Lagos')::date, 'seth.m43@example.test', 'seth.m43@example.test');
  if p_stage in ('meeting', 'onboarded', 'demo_held', 'setup', 'live') then
    update public.crm_records set demo_rule_exempt_at = now() where id = v_id;
    update public.crm_records set stage = p_stage where id = v_id;
  end if;
  perform set_config('mingla.crm4847_review_restore', '', true);
  update public.crm_record_pipelines set grade = 'B', grade_source = 'score', joined_at = now() - interval '3 days' where record_id = v_id and pipeline = 'hosts';
  if p_owner is not null then
    insert into public.crm_record_owners (record_id, owner_email, added_by, pipeline, is_main)
    values (v_id, coalesce((select email from tx_people where who = p_owner), p_owner), 'seth.m43@example.test', 'hosts', true);
  end if;
  if v_email is not null then
    insert into public.crm_record_identifiers (record_id, kind, value, value_key, created_by)
    values (v_id, 'email', v_email, public.crm_ident_key('email', v_email), 'seth.m43@example.test');
  end if;
  return v_id;
end;
$fn$;
-- A No answer logged on the card (a call round).
create function pg_temp.no_answer(p_k text) returns void language sql as $fn$
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (pg_temp.id(p_k), 'touch', 'bayo.m43@usemingla.com', 'phone', 'outbound', 'no_answer', clock_timestamp(), 'hosts')
$fn$;
create function pg_temp.re(p_k text, p_round integer default null) returns public.crm_round_emails language sql as $fn$
  select e from public.crm_round_emails e where e.record_id = pg_temp.id(p_k) and (p_round is null or e.round = p_round)
   order by e.created_at desc limit 1
$fn$;
create function pg_temp.hist(p_k text, p_like text) returns text language sql as $fn$
  select count(*)::text from public.crm_activity a where a.record_id = pg_temp.id(p_k) and a.body like p_like
$fn$;
create function pg_temp.task_reason(p_k text, p_key text) returns text language sql as $fn$
  select w.close_reason from public.ops_work_cards w where w.engine_record_id = pg_temp.id(p_k) and w.engine_action_key = p_key and w.status = 'done'
   order by w.closed_at desc limit 1
$fn$;
create function pg_temp.act(p_k text) returns jsonb language sql as $fn$
  select to_jsonb(n) from public.crm_next_actions n where n.record_id = pg_temp.id(p_k)
$fn$;
create function pg_temp.booking(p_k text, p_call timestamptz) returns uuid
language plpgsql as $fn$
declare v uuid;
begin
  insert into public.book_call_leads (booking_key, audience, icp, name, email, venue, social_platform, social_url, call_at, status, scheduler_key, booker_time_zone)
  values ('m43:' || p_k, 'host', 'events', 'Booker ' || p_k, p_k || '@m43book.example.test', 'Lantern Room', 'instagram', 'https://instagram.com/m43', p_call, 'booked', 'host-demo', 'Africa/Lagos')
  returning id into v;
  insert into tx_ids (k, id) values ('bk_' || p_k, v);
  return v;
end;
$fn$;
create function pg_temp.stage(p_k text) returns text language sql as $fn$ select stage from public.crm_records where id = pg_temp.id(p_k) $fn$;
-- A working moment (next Wednesday 10:00 in Lagos) and a weekend one, for the runner's claim.
-- The next Wednesday 10:00 Lagos that is still to come: on a Wednesday after 10:00 it is next week's, so every
-- "due a minute ago" set below is due at the claim, whatever day the suite runs.
create function pg_temp.wed10() returns timestamptz language sql as $fn$
  select case when w > now() then w else w + interval '7 days' end from (
    select public.crm_engine_at(d + ((3 - extract(isodow from d)::integer + 7) % 7), time '10:00', 'Africa/Lagos') w
      from (select (now() at time zone 'Africa/Lagos')::date d) x) y
$fn$;
create function pg_temp.sat10() returns timestamptz language sql as $fn$ select pg_temp.wed10() + interval '3 days' $fn$;
create function pg_temp.claim(p_now timestamptz) returns jsonb language sql as $fn$ select public.crm_round_emails_claim(50, p_now) $fn$;
create function pg_temp.jobs_for(p_j jsonb, p_k text) returns integer language sql as $fn$
  select count(*)::integer from jsonb_array_elements(p_j->'jobs') j where (j->>'record_id')::uuid = pg_temp.id(p_k)
$fn$;

update public.ops_settings set value = value || '{"tasks_on": true, "on": true, "rounds": 6, "email_cap": 40}'::jsonb where key = 'call_schedule';
insert into public.ops_settings (key, value, updated_by) values ('outreach_runner', '{"on": true}'::jsonb, 'system')
on conflict (key) do update set value = public.ops_settings.value || '{"on": true}'::jsonb;

-- ───────────────────────────── DRAFT ─────────────────────────────
do $t$
declare a public.automations; v text; j jsonb;
begin
  select * into a from public.automations x where x.trigger->>'kind' = 'call_round';
  perform pg_temp.chk('DRAFT', 'one follow-up emails automation, a draft that is not live',
    a.name || '|' || a.status || '|' || a.enabled::text || '|' || coalesce(a.live_version::text, 'none') || '|' || a.origin,
    'Call schedule: follow-up emails|draft|false|none|pipeline');
  perform pg_temp.chk('DRAFT', 'six email steps round_1 to round_6, from the owner, replies to the owner',
    (select string_agg((s->>'id') || ':' || (s->>'from') || ':' || (s->>'reply_to'), ',' order by o) from jsonb_array_elements(a.draft->'steps') with ordinality x(s, o)),
    'round_1:owner:owner,round_2:owner:owner,round_3:owner:owner,round_4:owner:owner,round_5:owner:owner,round_6:owner:owner');
  perform pg_temp.chk('DRAFT', 'the draft passes the flow check', public.automation_validate_flow(a.draft, 'hosts')->>'ok', 'true');
  -- [TEST-MOD #4847] M44 renamed the card tokens and moved these six emails to {sender_first_name}
  -- (the words Seth approved are unchanged); the allowed set is now M44's (automation_validate_flow),
  -- and a {token|fallback words} form is checked too.
  perform pg_temp.chk('DRAFT', 'its words use only the card tokens',
    (select count(*)::text from regexp_matches(a.draft::text, '\{([a-z_]+)(?:\|[^{}]*)?\}', 'g') m
      where m[1] not in ('first_name','name','business_name','brand_name','city','sender_first_name','sender_name',
                         'card_name','owner_name','owner_first_name')), '0');
  perform pg_temp.chk('DRAFT', 'each email is signed with {sender_first_name} (M44)',
    (select count(*)::text from jsonb_array_elements(a.draft->'steps') x(s) where (s::text) like '%{sender_first_name}%'), '6');
  perform pg_temp.chk('DRAFT', 'not live: no step to send', coalesce(public.crm_round_email_live_step(1)::text, 'none'), 'none');
  perform pg_temp.card('d1', 'M43 Harmattan Draft', 'contacted', 'bayo');
  perform public.crm_next_action_sync(pg_temp.id('d1'));
  perform pg_temp.no_answer('d1');
  perform pg_temp.chk('DRAFT', 'a No answer while it is a draft queues nothing', (pg_temp.re('d1')).status || '|' || (pg_temp.re('d1')).reason, 'skipped|not_live');
  perform pg_temp.chk('DRAFT', 'the round''s task says the emails wait for approval', pg_temp.task_reason('d1', 'call_round:0:1'),
    'Closed by: call logged (no answer) by Bayo · follow-up emails wait for approval');
  perform pg_temp.chk('DRAFT', 'and History says nothing about an email', pg_temp.hist('d1', 'Round 1 email%'), '0');
  perform pg_temp.chk('DRAFT', 'the runner claims nothing', jsonb_array_length(pg_temp.claim(pg_temp.wed10())->'jobs')::text, '0');
  j := pg_temp.as_('bayo', 'select public.crm_call_schedule_get()::text')::jsonb;
  perform pg_temp.chk('DRAFT', 'Settings › Call schedule: waiting for approval, linked to the automation',
    (j->'follow_up'->>'waiting_approval') || '|' || (j->'follow_up'->>'id'), 'true|' || a.id::text);
  perform pg_temp.chk('DRAFT', 'and the daily cap', j->'follow_up'->>'cap', '40');
  -- Saving: the trigger and the six steps stay; words change.
  v := pg_temp.as_('bayo', format('select public.automation_save(%L, %L, %L, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %s, %L)::text',
         a.id, a.name, 'pipeline', '{"kind":"stage_entered","pipeline":"hosts","stage":"setup"}', '{"country":["US"]}',
         jsonb_set(a.draft, '{steps,0,subject}', '"Mingla Host and {card_name}"'), a.stops, a.draft_rev, 'Tighter subject'));
  perform pg_temp.lk('DRAFT', 'saving new words works', v, '{%');
  perform pg_temp.chk('DRAFT', 'the trigger stays a call round and filters are cleared',
    (select (trigger->>'kind') || '|' || filters::text || '|' || (draft->'steps'->0->>'subject') from public.automations where id = a.id), 'call_round|{}|Mingla Host and {card_name}');
  perform pg_temp.lk('DRAFT', 'a step removed is refused', pg_temp.as_('bayo', format('select public.automation_save(%L, %L, %L, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %s, %L)::text',
         a.id, a.name, 'pipeline', a.trigger, '{}', a.draft #- '{steps,5}', a.stops, a.draft_rev + 1, 'Five rounds')), 'ERR:22023:round_emails_shape:%');
  perform pg_temp.lk('DRAFT', 'a second follow-up emails automation is refused', pg_temp.as_('bayo', format('select public.automation_save(null, %L, %L, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, 0, %L)::text',
         'Another one', 'pipeline', a.trigger, '{}', a.draft, a.stops, 'A copy')), 'ERR:22023:bad_trigger:%');
  perform pg_temp.chk('DRAFT', 'still a draft after saving', (select status || '|' || enabled::text from public.automations where id = a.id), 'draft|false');
  perform pg_temp.chk('DRAFT', 'the generic processor never matches it',
    public.automation_4847_matches(a, 'call_outcome', 'hosts', '{"outcome":"no_answer"}'::jsonb, '{}'::jsonb)::text, 'false');
end;
$t$;

-- Every open Work card needs an owner and a watcher (a deferred check): run it now, not at commit.
set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── PUBLISH ─────────────────────────────
do $t$
declare a public.automations; v text;
begin
  select * into a from public.automations x where x.trigger->>'kind' = 'call_round';
  v := pg_temp.as_('seth', format('select public.automation_publish(%L, %s, %L)::text', a.id, a.draft_rev, 'Seth approved the words'));
  perform pg_temp.chk('PUBLISH', 'publishing makes version 1', (v::jsonb)->>'version', '1');
  perform pg_temp.chk('PUBLISH', 'and switches it on', (select status || '|' || enabled::text || '|' || live_version::text from public.automations where id = a.id), 'on|true|1');
  perform pg_temp.chk('PUBLISH', 'the live step is the published words', public.crm_round_email_live_step(1)->>'subject', 'Mingla Host and {card_name}');
  perform pg_temp.chk('PUBLISH', 'Settings no longer waits for approval', (pg_temp.as_('bayo', 'select public.crm_call_schedule_get()::text')::jsonb)->'follow_up'->>'waiting_approval', 'false');
end;
$t$;

-- ───────────────────────────── SEND ─────────────────────────────
do $t$
declare j jsonb; r public.crm_round_emails; v_job jsonb;
begin
  perform pg_temp.card('s1', 'M43 Lantern Send', 'contacted', 'bayo');
  perform public.crm_next_action_sync(pg_temp.id('s1'));
  perform pg_temp.no_answer('s1');
  r := pg_temp.re('s1');
  perform pg_temp.chk('SEND', 'a No answer queues round 1''s email', r.round || '|' || r.status || '|' || r.park_rounds, '1|queued|0');
  perform pg_temp.lk('SEND', 'the round''s task says the email goes by itself', pg_temp.task_reason('s1', 'call_round:0:1'),
    'Closed by: call logged (no answer) by Bayo · email goes%');
  -- Outside working hours it waits.
  j := pg_temp.claim(pg_temp.sat10());
  perform pg_temp.chk('SEND', 'on a Saturday it is not claimed', pg_temp.jobs_for(j, 's1')::text, '0');
  r := pg_temp.re('s1');
  perform pg_temp.chk('SEND', 'it waits for Monday 09:00 in the card''s zone', r.wait_reason || '|' || to_char(r.next_try_at at time zone 'Africa/Lagos', 'ID HH24:MI'), 'hours|1 09:00');
  -- In working hours it is claimed, with everything the runner needs.
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where id = r.id;
  j := pg_temp.claim(pg_temp.wed10());
  select x into v_job from jsonb_array_elements(j->'jobs') x where (x->>'record_id')::uuid = pg_temp.id('s1');
  perform pg_temp.chk('SEND', 'claimed on a Wednesday at 10:00', (v_job is not null)::text, 'true');
  perform pg_temp.chk('SEND', 'to the card''s email, from its owner''s Mingla address, with round 1''s live step',
    (v_job->>'to') || '|' || (v_job->>'sender') || '|' || (v_job->'step'->>'id') || '|' || (v_job->'card'->>'name'),
    's1.host@m43.example.test|bayo.m43@usemingla.com|round_1|M43 Lantern Send');
  perform pg_temp.chk('SEND', 'it is sending now', (pg_temp.re('s1')).status, 'sending');
  perform pg_temp.chk('SEND', 'a second claim does not hand it out again', pg_temp.jobs_for(pg_temp.claim(pg_temp.wed10()), 's1')::text, '0');
  perform public.crm_round_email_finish((v_job->>'id')::uuid, 'sent', null, 'Mingla Host and M43 Lantern Send', '18c0ffee43', '18c0ffee43');
  r := pg_temp.re('s1');
  perform pg_temp.chk('SEND', 'sent, with its subject and Gmail ids', r.status || '|' || r.subject || '|' || r.gmail_id, 'sent|Mingla Host and M43 Lantern Send|18c0ffee43');
  perform pg_temp.chk('SEND', 'History says it went by itself, from whom, to whom', pg_temp.hist('s1', 'Round 1 email sent by itself from bayo.m43@usemingla.com to s1.host@m43.example.test: Mingla Host and M43 Lantern Send'), '1');
  perform pg_temp.chk('SEND', 'the round''s task: call logged (no answer) · email sent', pg_temp.task_reason('s1', 'call_round:0:1'),
    'Closed by: call logged (no answer) by Bayo · email sent');
  perform pg_temp.chk('SEND', 'a second finish changes nothing (never twice)',
    (public.crm_round_email_finish(r.id, 'sent', null, 'x', '18c0ffee99', null)->>'unchanged') || '|' || (pg_temp.re('s1')).gmail_id, 'true|18c0ffee43');
  -- The same round again (a call-back reset the tries, then no answer): no second email.
  update public.crm_record_pipelines set call_tries = 0 where record_id = pg_temp.id('s1') and pipeline = 'hosts';
  perform pg_temp.no_answer('s1');
  perform pg_temp.chk('SEND', 'round 1 again: still one round 1 email', (select count(*)::text from public.crm_round_emails where record_id = pg_temp.id('s1') and round = 1), '1');
  -- Round 2 queues; round 3 comes before it goes: round 2 is superseded.
  perform pg_temp.no_answer('s1');
  perform pg_temp.chk('SEND', 'round 2 queues', (pg_temp.re('s1', 2)).status, 'queued');
  perform pg_temp.no_answer('s1');
  perform pg_temp.chk('SEND', 'round 3 supersedes the waiting round 2', (pg_temp.re('s1', 2)).status || '|' || (pg_temp.re('s1', 2)).reason || '|' || (pg_temp.re('s1', 3)).status,
    'skipped|superseded|queued');
  perform pg_temp.chk('SEND', 'History says round 2 did not go', pg_temp.hist('s1', 'Round 2 email not sent: the next round came first.'), '1');
end;
$t$;

set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── STOPS ─────────────────────────────
do $t$
declare j jsonb; v_bk uuid; i integer;
begin
  perform pg_temp.card('noemail', 'M43 Harmattan No email', 'contacted', 'bayo', null);
  perform public.crm_next_action_sync(pg_temp.id('noemail'));
  perform pg_temp.no_answer('noemail');
  perform pg_temp.chk('STOPS', 'no email on the card: skipped', (pg_temp.re('noemail')).reason, 'no_email');
  perform pg_temp.chk('STOPS', 'the task says so', pg_temp.task_reason('noemail', 'call_round:0:1'), 'Closed by: call logged (no answer) by Bayo · no email: the card has no email address');
  perform pg_temp.chk('STOPS', 'and History', pg_temp.hist('noemail', 'Round 1 email not sent: the card has no email address.'), '1');

  perform pg_temp.card('dnc', 'M43 Lantern Do not contact', 'contacted', 'bayo');
  update public.crm_records set contact_rule = 'do_not_contact', contact_rule_reason = 'They asked', contact_rule_by = 'seth.m43@example.test', contact_rule_at = now() where id = pg_temp.id('dnc');
  perform pg_temp.no_answer('dnc');
  perform pg_temp.chk('STOPS', 'Do not contact: skipped', (pg_temp.re('dnc')).reason, 'do_not_contact');
  perform pg_temp.card('warm', 'M43 Harmattan Warm intro', 'contacted', 'bayo');
  update public.crm_records set contact_rule = 'warm_intro_only', contact_rule_reason = 'Through Ada', contact_rule_by = 'seth.m43@example.test', contact_rule_at = now() where id = pg_temp.id('warm');
  perform pg_temp.no_answer('warm');
  perform pg_temp.chk('STOPS', 'Warm intro only: skipped', (pg_temp.re('warm')).reason, 'warm_intro_only');
  perform pg_temp.card('unsub', 'M43 Lantern Unsubscribed', 'contacted', 'bayo');
  insert into public.marketing_unsubscribes (contact_email, channel, scope) values ('unsub.host@m43.example.test', 'email', 'global');
  perform pg_temp.no_answer('unsub');
  perform pg_temp.chk('STOPS', 'unsubscribed: skipped', (pg_temp.re('unsub')).reason, 'unsubscribed');
  perform pg_temp.card('bounce', 'M43 Harmattan Bounced', 'contacted', 'bayo');
  insert into public.channel_suppressions (contact, channel, scope, reason) values ('bounce.host@m43.example.test', 'email', 'all', 'bounce');
  perform pg_temp.no_answer('bounce');
  perform pg_temp.chk('STOPS', 'bounced: skipped', (pg_temp.re('bounce')).reason, 'bounced');
  perform pg_temp.card('notmingla', 'M43 Lantern Not Mingla', 'contacted', 'chidi');
  perform pg_temp.no_answer('notmingla');
  perform pg_temp.chk('STOPS', 'an owner with no Mingla address: skipped', (pg_temp.re('notmingla')).reason, 'sender_not_mingla');

  -- Stops after it was queued are checked again when it would go.
  perform pg_temp.card('rep', 'M43 Harmattan Replied', 'contacted', 'bayo');
  perform pg_temp.no_answer('rep');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('rep'), 'touch', 'bayo.m43@usemingla.com', 'whatsapp', 'inbound', clock_timestamp(), 'hosts');
  perform pg_temp.card('park', 'M43 Lantern Parked', 'contacted', 'bayo');
  perform pg_temp.no_answer('park');
  perform public.crm_4847_park_core(pg_temp.id('park'), 'hosts', (now() at time zone 'Africa/Lagos')::date + 30, 'Later', 'bayo.m43@usemingla.com', null);
  perform pg_temp.card('bkd', 'M43 Harmattan Booked', 'contacted', 'bayo');
  perform pg_temp.no_answer('bkd');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (pg_temp.booking('bkd', now() + interval '2 days'), pg_temp.id('bkd'), 'picked', 'bayo.m43@usemingla.com');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where record_id in (pg_temp.id('rep'), pg_temp.id('park'), pg_temp.id('bkd'));
  j := pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('STOPS', 'replied since: skipped when it would go', (pg_temp.re('rep')).reason, 'replied');
  perform pg_temp.chk('STOPS', 'parked since: skipped', (pg_temp.re('park')).reason, 'parked');
  perform pg_temp.chk('STOPS', 'a demo booked (the card moved on): skipped', pg_temp.stage('bkd') || '|' || (pg_temp.re('bkd')).reason, 'meeting|stage_moved');
  perform pg_temp.chk('STOPS', 'none of them was handed to the runner', (pg_temp.jobs_for(j, 'rep') + pg_temp.jobs_for(j, 'park') + pg_temp.jobs_for(j, 'bkd'))::text, '0');

  -- The 6th round's own park does not stop the last note; the one more round after it has no email.
  perform pg_temp.card('six', 'M43 Lantern Six rounds', 'contacted', 'bayo');
  for i in 1..6 loop perform pg_temp.no_answer('six'); end loop;
  perform pg_temp.chk('STOPS', 'after six rounds the card is parked', (select (parked_until is not null)::text || '|' || park_rounds from public.crm_record_pipelines where record_id = pg_temp.id('six') and pipeline = 'hosts'), 'true|1');
  perform pg_temp.chk('STOPS', 'round 6 is queued and marked as the end of the schedule', (pg_temp.re('six', 6)).status || '|' || (pg_temp.re('six', 6)).ends_schedule::text, 'queued|true');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where record_id = pg_temp.id('six') and round = 6;
  j := pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('STOPS', 'its own park does not stop the last note', pg_temp.jobs_for(j, 'six')::text || '|' || (pg_temp.re('six', 6)).status, '1|sending');
  update public.crm_record_pipelines set parked_until = null, parked_reason = null where record_id = pg_temp.id('six') and pipeline = 'hosts';  -- back from park
  perform pg_temp.no_answer('six');
  perform pg_temp.chk('STOPS', 'the one more round after a park sends no email', (pg_temp.re('six')).park_rounds || '|' || (pg_temp.re('six')).reason, '1|after_park');

  -- The schedule off, the automation off, the runner off.
  perform pg_temp.card('off', 'M43 Harmattan Off', 'contacted', 'bayo');
  perform pg_temp.no_answer('off');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where record_id = pg_temp.id('off');
  update public.ops_settings set value = value || '{"on": false}'::jsonb where key = 'call_schedule';
  perform pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('STOPS', 'the call schedule off: a waiting email does not go', (pg_temp.re('off')).reason, 'schedule_off');
  perform pg_temp.no_answer('notmingla');   -- a new round while off is not queued either
  perform pg_temp.chk('STOPS', 'and nothing new is queued', (pg_temp.re('notmingla', 2)).status, 'skipped');
  update public.ops_settings set value = value || '{"on": true}'::jsonb where key = 'call_schedule';
  perform pg_temp.card('aoff', 'M43 Lantern Automation off', 'contacted', 'bayo');
  perform pg_temp.no_answer('aoff');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where record_id = pg_temp.id('aoff');
  perform pg_temp.chk('STOPS', 'switching the follow-up emails off needs a reason and works',
    pg_temp.as_('seth', format('select public.automation_set_on(%L, false, %L)::text', (select id from public.automations where trigger->>'kind' = 'call_round'), 'Pausing the emails'))::jsonb->>'status', 'off');
  perform pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('STOPS', 'switched off: a waiting email does not go', (pg_temp.re('aoff')).reason, 'not_live');
  perform pg_temp.as_('seth', format('select public.automation_set_on(%L, true, %L)::text', (select id from public.automations where trigger->>'kind' = 'call_round'), 'Back on'));
  update public.ops_settings set value = value || '{"on": false}'::jsonb where key = 'outreach_runner';
  perform pg_temp.chk('STOPS', 'the runner off: the claim says so', pg_temp.claim(pg_temp.wed10())->>'skipped', 'off');
  update public.ops_settings set value = value || '{"on": true}'::jsonb where key = 'outreach_runner';
end;
$t$;

set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── CAP ─────────────────────────────
do $t$
declare j jsonb; i integer; v_n integer;
begin
  perform pg_temp.chk('CAP', 'the cap is a setting (5 to 200)', pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"email_cap": 3}''::jsonb)::text'), 'ERR:22023:invalid_setting: Round emails a day are 5 to 200 per sender.');
  perform pg_temp.as_('seth', 'select public.crm_call_schedule_set(''{"email_cap": 5}''::jsonb)::text');
  perform pg_temp.chk('CAP', 'saved', public.crm_call_schedule_cfg()->>'email_cap', '5');
  -- Bayo's sends so far today: clear them so the cap is counted from here.
  delete from public.crm_round_emails where sender_email = 'bayo.m43@usemingla.com' and status in ('sent', 'sending');
  for i in 1..7 loop
    perform pg_temp.card('cap' || i, 'M43 Harmattan Cap ' || i, 'contacted', 'bayo');
    perform pg_temp.no_answer('cap' || i);
  end loop;
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where status = 'queued';
  j := pg_temp.claim(pg_temp.wed10());
  select count(*) into v_n from jsonb_array_elements(j->'jobs') x where x->>'sender' = 'bayo.m43@usemingla.com';
  perform pg_temp.chk('CAP', 'at most 5 a day from one sender', v_n::text, '5');
  perform pg_temp.chk('CAP', 'the rest wait for the next working day at 09:00',
    (select count(*)::text from public.crm_round_emails e where e.record_id in (select id from tx_ids where k like 'cap%') and e.status = 'queued' and e.wait_reason = 'cap'
       and to_char(e.next_try_at at time zone 'Africa/Lagos', 'HH24:MI') = '09:00'), '2');
  update public.ops_settings set value = value || '{"email_cap": 40}'::jsonb where key = 'call_schedule';
end;
$t$;

-- ───────────────────────────── HELD, RETRY, SETTLE ─────────────────────────────
do $t$
declare r public.crm_round_emails; j jsonb;
begin
  delete from public.crm_round_emails where status = 'sending';   -- the CAP claims are done with
  perform pg_temp.card('held', 'M43 Lantern Held', 'contacted', 'bayo');
  perform pg_temp.no_answer('held');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where record_id = pg_temp.id('held');
  j := pg_temp.claim(pg_temp.wed10());
  r := pg_temp.re('held');
  perform public.crm_round_email_finish(r.id, 'held', 'a blank on the card: first name');
  perform pg_temp.chk('HELD', 'a blank holds it', (pg_temp.re('held')).status || '|' || (pg_temp.re('held')).reason, 'held|a blank on the card: first name');
  perform pg_temp.chk('HELD', 'History says so once', pg_temp.hist('held', 'Round 1 email held: a blank on the card: first name.%'), '1');
  perform pg_temp.chk('HELD', 'the task says it is held', pg_temp.task_reason('held', 'call_round:0:1'), 'Closed by: call logged (no answer) by Bayo · email held: a blank on the card: first name');
  update public.crm_round_emails set next_try_at = now() - interval '1 minute' where id = r.id;
  j := pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('HELD', 'it is tried again on a later run', pg_temp.jobs_for(j, 'held')::text, '1');
  perform public.crm_round_email_finish(r.id, 'held', 'a blank on the card: first name');
  perform pg_temp.chk('HELD', 'held again: still one History line', pg_temp.hist('held', 'Round 1 email held:%'), '1');

  perform pg_temp.card('retry', 'M43 Harmattan Retry', 'contacted', 'bayo');
  perform pg_temp.no_answer('retry');
  r := pg_temp.re('retry');
  for i in 1..3 loop
    update public.crm_round_emails set next_try_at = now() - interval '1 minute' where id = r.id;
    j := pg_temp.claim(pg_temp.wed10());
    perform public.crm_round_email_finish(r.id, 'retry', 'Gmail didn''t take it');
    if i < 3 then
      perform pg_temp.chk('HELD', format('Gmail refused it (try %s): queued again in 15 minutes', i), (pg_temp.re('retry')).status, 'queued');
    end if;
  end loop;
  perform pg_temp.chk('HELD', 'after 3 tries it failed, with History', (pg_temp.re('retry')).status || '|' || pg_temp.hist('retry', 'Round 1 email not sent: Gmail didn''t take it.%'), 'failed|1');

  -- A runner stopped after Gmail took it: settled as sent from its send key, never sent again.
  perform pg_temp.card('settle', 'M43 Lantern Settle', 'contacted', 'bayo');
  perform pg_temp.no_answer('settle');
  r := pg_temp.re('settle');
  update public.crm_round_emails set status = 'sending', claimed_at = now() - interval '31 minutes', sender_email = 'bayo.m43@usemingla.com' where id = r.id;
  insert into public.outreach_email_claims (id, record_id, claimed_by, sent_at) values (r.id, r.record_id, 'bayo.m43@usemingla.com', now() - interval '30 minutes');
  perform pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('HELD', 'a send left sending that Gmail took is settled as sent', (pg_temp.re('settle')).status, 'sent');
  perform pg_temp.card('unsure', 'M43 Harmattan Unsure', 'contacted', 'bayo');
  perform pg_temp.no_answer('unsure');
  r := pg_temp.re('unsure');
  update public.crm_round_emails set status = 'sending', claimed_at = now() - interval '31 minutes', sender_email = 'bayo.m43@usemingla.com' where id = r.id;
  insert into public.outreach_email_claims (id, record_id, claimed_by) values (r.id, r.record_id, 'bayo.m43@usemingla.com');
  perform pg_temp.claim(pg_temp.wed10());
  perform pg_temp.chk('HELD', 'one Gmail may have taken is failed, never sent again', (pg_temp.re('unsure')).status, 'failed');
end;
$t$;

set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── BOOKED ─────────────────────────────
do $t$
declare v text; v_bk uuid; v_bk2 uuid; j jsonb; v_card uuid;
begin
  -- Any link moves a card before Demo booked; the stage it came from is kept.
  perform pg_temp.card('b1', 'M43 Harmattan Hand link', 'contacted', 'bayo');
  v_bk := pg_temp.booking('b1', now() + interval '3 days');
  v := pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('b1'), 'picked'));
  perform pg_temp.chk('BOOKED', 'a link by hand moves the card to Demo booked', pg_temp.stage('b1'), 'meeting');
  perform pg_temp.chk('BOOKED', 'History says how', pg_temp.hist('b1', 'On proof: Bayo linked a booked demo to the card'), '1');
  perform pg_temp.chk('BOOKED', 'the stage it came from is kept', (select from_stage || '|' || link_source from public.crm_booking_moves where booking_id = v_bk), 'contacted|picked');
  perform pg_temp.card('b2', 'M43 Lantern Suggestion', 'prospect', 'bayo');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, occurred_at, pipeline)
  values (pg_temp.id('b2'), 'touch', 'bayo.m43@usemingla.com', 'email', 'outbound', now() - interval '1 day', 'hosts');
  v := pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', pg_temp.booking('b2', now() + interval '4 days'), pg_temp.id('b2'), 'confirmed_suggestion'));
  perform pg_temp.chk('BOOKED', 'a same email or phone suggestion moves it too', pg_temp.stage('b2') || '|' || pg_temp.hist('b2', 'On proof: Bayo linked their booked demo (the same email or phone)'), 'meeting|1');
  -- Unlink puts it back, with History.
  v := pg_temp.as_('bayo', format('select public.crm_demo_unlink(%L)::text', v_bk));
  perform pg_temp.lk('BOOKED', 'the unlink works', v, '{%');
  perform pg_temp.chk('BOOKED', 'and the card is back in Reaching out', pg_temp.stage('b1'), 'contacted');
  perform pg_temp.chk('BOOKED', 'History says why', pg_temp.hist('b1', 'Back to Reaching out: the booked demo was unlinked (that booking had moved the card to Demo booked).'), '1');
  perform pg_temp.chk('BOOKED', 'the move is marked undone', (select undone_how from public.crm_booking_moves where booking_id = v_bk), 'stage_back');
  perform pg_temp.lk('BOOKED', 'and the next action is a call round again', pg_temp.act('b1')->>'title', 'Call round%');
  -- Replied (legacy) goes back to Reaching out.
  perform pg_temp.card('b3', 'M43 Harmattan Was replied', 'replied', 'bayo');
  v_bk := pg_temp.booking('b3', now() + interval '3 days');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('b3'), 'picked'));
  perform pg_temp.as_('bayo', format('select public.crm_demo_unlink(%L)::text', v_bk));
  perform pg_temp.chk('BOOKED', 'from Replied (legacy) the unlink lands in Reaching out', pg_temp.stage('b3'), 'contacted');
  -- Another booked demo holds the stage.
  perform pg_temp.card('b4', 'M43 Lantern Two demos', 'contacted', 'bayo');
  v_bk := pg_temp.booking('b4', now() + interval '3 days');
  v_bk2 := pg_temp.booking('b4x', now() + interval '5 days');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('b4'), 'picked'));
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk2, pg_temp.id('b4'), 'picked'));
  perform pg_temp.as_('bayo', format('select public.crm_demo_unlink(%L)::text', v_bk));
  perform pg_temp.chk('BOOKED', 'another booked demo holds Demo booked', pg_temp.stage('b4') || '|' || (select undone_how from public.crm_booking_moves where booking_id = v_bk), 'meeting|another_demo');
  -- A card that moved on stays where it is.
  perform pg_temp.card('b5', 'M43 Harmattan Moved on', 'contacted', 'bayo');
  v_bk := pg_temp.booking('b5', now() - interval '3 hours');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('b5'), 'picked'));
  update public.crm_record_demos set outcome = 'yes', outcome_at = now(), outcome_by = 'bayo.m43@usemingla.com' where booking_id = v_bk;
  perform pg_temp.chk('BOOKED', 'the demo held moves it on', pg_temp.stage('b5'), 'demo_held');
  v := pg_temp.as_('bayo', format('select public.crm_demo_unlink(%L)::text', v_bk));
  perform pg_temp.chk('BOOKED', 'unlinking after it moved on leaves the stage', pg_temp.stage('b5') || '|' || (select undone_how from public.crm_booking_moves where booking_id = v_bk), 'demo_held|moved_on');
  -- A stage a person set (no booking move kept) is still refused.
  perform pg_temp.card('b6', 'M43 Lantern Person set', 'meeting', 'bayo');
  v_bk := pg_temp.booking('b6', now() + interval '3 days');
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('b6'), 'picked', 'bayo.m43@usemingla.com');
  update public.crm_records set demo_rule_exempt_at = null where id = pg_temp.id('b6');
  perform pg_temp.lk('BOOKED', 'a Demo booked a person set: the unlink is still refused', pg_temp.as_('bayo', format('select public.crm_demo_unlink(%L)::text', v_bk)), 'ERR:22023:demo_in_use:%');

  -- Undoing a merge that sends the booking back puts the kept card back.
  perform pg_temp.card('mk', 'M43 Harmattan Keeper', 'contacted', 'bayo');
  perform pg_temp.card('md', 'M43 Harmattan Keeper Lagos', 'contacted', 'bayo', 'md.dup@m43.example.test');
  v_bk := pg_temp.booking('md', now() + interval '3 days');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('md'), 'picked'));
  perform pg_temp.chk('BOOKED', 'the duplicate''s booking moved it to Demo booked', pg_temp.stage('md'), 'meeting');
  j := pg_temp.as_('bayo', format('select public.crm_record_merge(%L, %L, %L)::text', pg_temp.id('mk'), pg_temp.id('md'), 'm43-merge-key-0001'))::jsonb;
  perform pg_temp.chk('BOOKED', 'the merge takes the later stage for the kept card', pg_temp.stage('mk'), 'meeting');
  v := pg_temp.as_('bayo', format('select public.crm_record_unmerge(%L)::text', (j->>'merge_id')::uuid));
  perform pg_temp.lk('BOOKED', 'undoing the merge is not refused', v, '{%');
  perform pg_temp.chk('BOOKED', 'the kept card is back where it was before the booking moved it', pg_temp.stage('mk'), 'contacted');
  perform pg_temp.chk('BOOKED', 'History says why', pg_temp.hist('mk', 'Back to Reaching out: undoing the merge sent the booked demo back to M43 Harmattan Keeper Lagos (that booking had moved the card to Demo booked).'), '1');
  perform pg_temp.lk('BOOKED', 'the answer says so', (v::jsonb)->>'stage_note', 'M43 Harmattan Keeper is back in Reaching out, where it was before the booking moved it%');
  perform pg_temp.chk('BOOKED', 'the duplicate has its demo back, at Demo booked', pg_temp.stage('md') || '|' || public.crm_record_has_demo(pg_temp.id('md'))::text, 'meeting|true');

  -- Demo held or later never moves back: Call booked at the booking time.
  perform pg_temp.card('h1', 'M43 Lantern Held card', 'demo_held', 'bayo');
  v_bk := pg_temp.booking('h1', now() + interval '1 hour');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('h1'), 'picked'));
  perform pg_temp.chk('BOOKED', 'a Demo held card stays in Demo held', pg_temp.stage('h1'), 'demo_held');
  j := pg_temp.act('h1');
  perform pg_temp.lk('BOOKED', 'its next action is Call booked at the booking time', (j->>'action') || '|' || (j->>'title'), 'call_booked|Call booked · %');
  perform pg_temp.chk('BOOKED', 'due at the call', ((j->>'due_at')::timestamptz = (select call_at from public.book_call_leads where id = v_bk))::text, 'true');
  perform pg_temp.chk('BOOKED', 'what closes it', j->>'closes', 'Closes when the call''s outcome is logged.');
  v_card := (j->>'card_id')::uuid;
  perform pg_temp.chk('BOOKED', 'a Work card (Auto) shows it on Tasks and Next up', (select (engine_record_id = pg_temp.id('h1'))::text from public.ops_work_cards where id = v_card), 'true');
  perform pg_temp.chk('BOOKED', 'Next up has it', (select count(*)::text from jsonb_array_elements((pg_temp.as_('bayo', 'select public.work_next_up(null, ''mine'')::text')::jsonb)->'boxes') b,
     jsonb_array_elements(b->'items') i where i->>'record_id' = pg_temp.id('h1')::text and i->>'action' = 'call_booked'), '1');
  insert into public.crm_activity (record_id, kind, actor_email, channel, direction, call_outcome, occurred_at, pipeline)
  values (pg_temp.id('h1'), 'touch', 'bayo.m43@usemingla.com', 'phone', 'outbound', 'spoke_follow_up', clock_timestamp(), 'hosts');
  perform pg_temp.chk('BOOKED', 'the call''s outcome logged closes it', (select close_reason from public.ops_work_cards where id = v_card), 'Closed by: call logged (spoke follow up) by Bayo');
  perform pg_temp.chk('BOOKED', 'and the card goes back to its own next step', pg_temp.act('h1')->>'action', 'send_setup');
  -- A Live card: the booking's outcome closes it too.
  perform pg_temp.card('l1', 'M43 Harmattan Live card', 'live', 'bayo');
  v_bk := pg_temp.booking('l1', now() + interval '2 days');
  perform pg_temp.as_('bayo', format('select public.crm_demo_link(%L, %L, %L)::text', v_bk, pg_temp.id('l1'), 'picked'));
  perform pg_temp.chk('BOOKED', 'a Live card stays Live with Call booked', pg_temp.stage('l1') || '|' || (pg_temp.act('l1')->>'action'), 'live|call_booked');
  update public.crm_record_demos set outcome = 'not_now', outcome_at = now(), outcome_by = 'bayo.m43@usemingla.com' where booking_id = v_bk;
  perform pg_temp.chk('BOOKED', 'the booking''s outcome closes it, and the stage stays', pg_temp.stage('l1') || '|' || (pg_temp.act('l1')->>'action'), 'live|check_in');
  -- A cancelled booking linked leaves the card; on again, it moves it like a new link.
  perform pg_temp.card('cx', 'M43 Lantern Cancelled', 'contacted', 'bayo');
  v_bk := pg_temp.booking('cx', now() + interval '2 days');
  update public.book_call_leads set status = 'cancelled', status_changed_at = now() where id = v_bk;
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('cx'), 'picked', 'bayo.m43@usemingla.com');
  perform pg_temp.chk('BOOKED', 'a cancelled booking linked does not move the card', pg_temp.stage('cx'), 'contacted');
  update public.book_call_leads set status = 'booked', status_changed_at = now() where id = v_bk;
  perform pg_temp.chk('BOOKED', 'booked again, it moves it', pg_temp.stage('cx') || '|' || (select from_stage from public.crm_booking_moves where booking_id = v_bk), 'meeting|contacted');
  -- A booking the engine did not move the card for keeps "Move to Demo booked" (the fixture skips the move).
  perform pg_temp.card('np', 'M43 Lantern Not moved', 'contacted', 'bayo');
  v_bk := pg_temp.booking('np', now() + interval '2 days');
  alter table public.crm_record_demos disable trigger crm_zz_next_action_on_demo;
  insert into public.crm_record_demos (booking_id, record_id, link_source, linked_by) values (v_bk, pg_temp.id('np'), 'picked', 'bayo.m43@usemingla.com');
  alter table public.crm_record_demos enable trigger crm_zz_next_action_on_demo;
  perform public.crm_next_action_sync(pg_temp.id('np'));
  perform pg_temp.chk('BOOKED', 'a card the booking could not move asks to be moved', pg_temp.stage('np') || '|' || (pg_temp.act('np')->>'title'),
    'contacted|Move to Demo booked · the booking could not move it');
end;
$t$;

set constraints all immediate;
set constraints all deferred;

-- ───────────────────────────── READS ─────────────────────────────
do $t$
begin
  perform pg_temp.lk('READS', 'a person cannot read the round emails', pg_temp.as_('bayo', 'select count(*)::text from public.crm_round_emails'), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'a person cannot claim them', pg_temp.as_('bayo', 'select public.crm_round_emails_claim(5, now())::text'), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'a person cannot finish one', pg_temp.as_('bayo', format('select public.crm_round_email_finish(%L, ''sent'')::text', gen_random_uuid())), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'anon cannot claim', pg_temp.anon('select public.crm_round_emails_claim(5, now())::text'), 'ERR:42501:%');
  perform pg_temp.lk('READS', 'a person cannot read the booking moves', pg_temp.as_('bayo', 'select count(*)::text from public.crm_booking_moves'), 'ERR:42501:%');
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
  if f > 0 then raise exception 'ISSUE-4847 M43 FAIL: % of % checks failed', f, n; end if;
  if n < 100 then raise exception 'ISSUE-4847 M43 FAIL: only % checks ran; the suite did not execute fully', n; end if;
  raise notice '#4847 M43 round emails and booking moves implementor: % of % checks passed', n, n;
end;
$t$;

rollback;
