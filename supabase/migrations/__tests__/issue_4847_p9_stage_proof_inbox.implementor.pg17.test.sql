-- Issue #4847 P9 (M25): stages edited from the Pipeline board, and Messages names a card alert -- implementor suite.
-- Harness copied from issue_4847_review_brand_evidence (same people and helpers). Everything rolls back.
-- Demo brands only.
--
-- MINGLA-INVARIANT: I-CRM-STAGE-EDITS-NEED-A-PERSON-AND-REASON | issue #4847 | crm_stage_set_proof, like every S35
--   edit, is a person's change with a reason, saved as a version; an agent, anon and a missing reason are refused.
-- MINGLA-INVARIANT: I-CRM-AUTO-STAGE-KEEPS-ITS-PROOF | issue #4847 | Live (automatic), legacy stages, states (Lost,
--   Stopped) and the Locals stages keep their proof rule; they can be renamed only.
-- MINGLA-INVARIANT: I-CRM-REVIEW-SUGGESTS-OWN-PROOF-ONLY | issue #4847 | crm_4847_review_suggest skips stages with no rule or a reused rule.
-- MINGLA-INVARIANT: I-INBOX-NAMES-CARD-ALERTS | issue #4847 | team_inbox gives a Work board alert told through the
--   team path its kind, channel, title and card ('crm'), so Admin never shows it as "A teammate mentioned you".
--
--   PROOF    a person sets a stage's proof rule with a reason: the rule changes, a 'proof' version is saved, a
--            later move into the stage needs that proof; the same rule twice is a no-op.
--   REFUSE   no reason, an unknown rule, Live, a legacy stage, Lost, a Locals stage, an agent: refused, nothing changes.
--   GRANT    anon cannot call crm_stage_set_proof.
--   RESTORE  restoring the version before the change puts the old rule back.
--   NEW      a stage added from the board (crm_stage_add) is a column in crm_pipeline_def and takes a proof rule;
--            a renamed stage keeps its id.
--   REVIEW   Review suggests a stage only when its own non-empty proof rule is met: a stage added from the board
--            with no rule, or with a rule an earlier stage already has, never becomes the suggestion.
--   INBOX    a WhatsApp reply alert told to a teammate reads back from team_inbox with crm.alert_kind follow_up,
--            verb whatsapp, the card's id and name; a team chat mention carries crm null.
--
-- FAILS-ON-REVERT: without M25 crm_stage_set_proof does not exist (every PROOF, REFUSE, GRANT and RESTORE check
-- fails), crm_stage_versions refuses the 'proof' action, and team_inbox has no 'crm' key (INBOX-1 to INBOX-4 fail).

\set ON_ERROR_STOP on
begin;

alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;

create temp table tx_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into tx_people (who, id, email) values
  ('seth', '45780000-0000-4000-c000-000000000001', 'seth.w74571@test.local'),
  ('tao',  '45780000-0000-4000-c000-000000000002', 'tao.w74571@test.local'),
  ('kemi', '45780000-0000-4000-c000-000000000003', 'kemi.w74571@test.local');
insert into auth.users (id, email, email_confirmed_at) select id, email, now() from tx_people;
insert into public.admin_users (email, role, status, accepted_at) values ('seth.w74571@test.local', 'owner', 'active', now());
insert into public.admin_team_members (email, role, status, accepted_at)
  select email, 'growth', 'active', now() from tx_people where who <> 'seth';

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
create function pg_temp.email(p_who text) returns text language sql as $fn$ select email from tx_people where who = p_who $fn$;

-- A host card (Harmattan, demo brand).
create function pg_temp.host(p_k text, p_name text, p_stage text default 'prospect') returns uuid
language plpgsql as $fn$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.crm_records (id, pipeline, name, stage, created_by, updated_by)
  values (v_id, 'hosts', p_name, p_stage, 'seth.w74571@test.local', 'seth.w74571@test.local');
  insert into public.crm_record_owners (record_id, owner_email, added_by) values (v_id, 'tao.w74571@test.local', 'seth.w74571@test.local');
  return pg_temp.keep(p_k, v_id);
end;
$fn$;
create function pg_temp.rule(p_pipeline text, p_id text) returns text
language sql as $fn$ select proof_rule from public.crm_stages where pipeline = p_pipeline and id = p_id $fn$;
create function pg_temp.setp(p_who text, p_pipeline text, p_id text, p_rule text, p_reason text) returns text
language sql as $fn$
  select pg_temp.person(p_who, format('select public.crm_stage_set_proof(%L, %L, %L, %L)::text', p_pipeline, p_id, p_rule, p_reason))
$fn$;

do $t$
declare v_out text; v_ver bigint; v_before bigint; v_inbox jsonb; v_m jsonb; v_alert uuid; v_kemi uuid;
begin
  -- ── PROOF ──
  select max(id) into v_before from public.crm_stage_versions where pipeline = 'hosts';
  v_out := pg_temp.setp('kemi', 'hosts', 'demo_held', 'first_touch', 'Seth: a held demo is proven by the call log for now');
  perform pg_temp.lk('PROOF-1', 'a person sets Demo held''s proof rule with a reason', v_out, '%"changed": true%');
  perform pg_temp.chk('PROOF-2', 'the rule is saved', pg_temp.rule('hosts', 'demo_held'), 'first_touch');
  select id into v_ver from public.crm_stage_versions where pipeline = 'hosts' and action = 'proof' order by id desc limit 1;
  perform pg_temp.chk('PROOF-3', 'a proof version is saved with who and why',
    (select actor_email || '|' || reason from public.crm_stage_versions where id = v_ver),
    'kemi.w74571@test.local|Seth: a held demo is proven by the call log for now');
  perform pg_temp.host('h1', 'Harmattan P9 Garden');
  perform pg_temp.chk('PROOF-4', 'a move into the stage now needs that proof',
    public.crm_stage_proof_missing(pg_temp.id('h1'), 'hosts', 'prospect', 'demo_held'), 'first_touch');
  v_out := pg_temp.setp('kemi', 'hosts', 'demo_held', 'first_touch', 'again');
  perform pg_temp.lk('PROOF-5', 'the same rule twice changes nothing', v_out, '%"changed": false%');
  perform pg_temp.chk('PROOF-6', 'and saves no second version',
    (select count(*)::text from public.crm_stage_versions where pipeline = 'hosts' and id > v_before), '1');

  -- ── REFUSE ──
  perform pg_temp.lk('REFUSE-1', 'no reason is refused', pg_temp.setp('kemi', 'hosts', 'setup', 'none', ''), 'ERR:%');
  perform pg_temp.lk('REFUSE-2', 'an unknown rule is refused', pg_temp.setp('kemi', 'hosts', 'setup', 'vibes', 'why'), 'ERR:22023:invalid_proof%');
  perform pg_temp.lk('REFUSE-3', 'Live (automatic) keeps its rule', pg_temp.setp('kemi', 'hosts', 'live', 'none', 'why'), 'ERR:22023:stage_fixed%');
  perform pg_temp.lk('REFUSE-4', 'a legacy stage keeps its rule', pg_temp.setp('kemi', 'hosts', 'replied', 'first_touch', 'why'), 'ERR:22023:stage_fixed%');
  perform pg_temp.lk('REFUSE-5', 'Lost keeps its rule', pg_temp.setp('kemi', 'hosts', 'lost', 'none', 'why'), 'ERR:22023:stage_fixed%');
  perform pg_temp.lk('REFUSE-6', 'a Locals stage keeps its rule', pg_temp.setp('kemi', 'locals', 'applied', 'first_touch', 'why'), 'ERR:22023:stage_fixed%');
  perform pg_temp.lk('REFUSE-7', 'an agent cannot change a proof rule',
    pg_temp.agent('kemi', format('select public.crm_stage_set_proof(%L, %L, %L, %L)::text', 'hosts', 'setup', 'none', 'agent says')), 'ERR:%');
  perform pg_temp.chk('REFUSE-8', 'nothing changed on the refused stages',
    pg_temp.rule('hosts', 'live') || '|' || pg_temp.rule('hosts', 'setup') || '|' || pg_temp.rule('hosts', 'lost'), 'brand_on_sale|demo_outcome_yes|reason');

  -- ── GRANT ──
  perform pg_temp.chk('GRANT-1', 'anon cannot call crm_stage_set_proof',
    has_function_privilege('anon', 'public.crm_stage_set_proof(text, text, text, text)', 'EXECUTE')::text, 'false');

  -- ── RESTORE ──
  v_out := pg_temp.person('kemi', format('select public.crm_stage_restore(%s, %L)::text', v_before, 'undo the proof change'));
  perform pg_temp.lk('RESTORE-1', 'restoring the version before puts the old rule back', v_out || '|' || pg_temp.rule('hosts', 'demo_held'), '%|demo_held');

  -- ── NEW ──
  v_out := pg_temp.person('kemi', format('select public.crm_stage_add(%L, %L, %L, null, %L, null, %L)::text', 'hosts', 'Contract sent', 'selling', 'none', 'From the board'));
  perform pg_temp.chk('NEW-1', 'a stage added from the board is a column of the pipeline',
    (select s->>'label' from jsonb_array_elements(public.crm_pipeline_def('hosts')->'stages') s where s->>'id' = 'contract_sent'), 'Contract sent');
  v_out := pg_temp.setp('kemi', 'hosts', 'contract_sent', 'first_paid_order', 'Only after a sale');
  perform pg_temp.chk('NEW-2', 'the new stage takes a proof rule', pg_temp.rule('hosts', 'contract_sent'), 'first_paid_order');
  v_out := pg_temp.person('kemi', format('select public.crm_stage_rename(%L, %L, %L, null, %L)::text', 'hosts', 'contract_sent', 'Agreement out', 'Clearer'));
  perform pg_temp.chk('NEW-3', 'a rename keeps the id',
    (select id || '|' || label from public.crm_stages where pipeline = 'hosts' and label = 'Agreement out'), 'contract_sent|Agreement out');
  v_out := pg_temp.person('kemi', format('select public.crm_stage_rename(%L, %L, %L, null, %L)::text', 'hosts', 'live', 'On Mingla', 'Shorter'));
  perform pg_temp.chk('NEW-4', 'Live (automatic) can be renamed',
    (select label || '|' || is_auto::text from public.crm_stages where pipeline = 'hosts' and id = 'live'), 'On Mingla|true');

  -- ── REVIEW ──
  perform pg_temp.host('r1', 'Harmattan P9 Rooftop');
  insert into public.crm_activity (record_id, kind, direction, channel, actor_email, body, occurred_at)
  values (pg_temp.id('r1'), 'touch', 'outbound', 'whatsapp', 'tao.w74571@test.local', 'First message', now() - interval '1 day');
  perform pg_temp.chk('REVIEW-1', 'a card with a first touch is suggested Reaching out',
    public.crm_4847_review_suggest(pg_temp.id('r1'), 'hosts')->>'stage', 'contacted');
  v_out := pg_temp.person('kemi', format('select public.crm_stage_add(%L, %L, %L, null, %L, null, %L)::text', 'hosts', 'Board stage', 'selling', 'none', 'P9 review check'));
  perform pg_temp.chk('REVIEW-2', 'a stage added at the end with no rule is never the suggestion',
    public.crm_4847_review_suggest(pg_temp.id('r1'), 'hosts')->>'stage', 'contacted');
  v_out := pg_temp.setp('kemi', 'hosts', 'board_stage', 'first_touch', 'P9 review check: a reused rule');
  perform pg_temp.chk('REVIEW-3', 'nor when it reuses an earlier stage''s rule the card meets',
    public.crm_4847_review_suggest(pg_temp.id('r1'), 'hosts')->>'stage', 'contacted');
  perform pg_temp.chk('REVIEW-4', 'a person can still pick it: it is an option whose proof holds',
    (select (o->>'ok') from jsonb_array_elements(public.crm_4847_review_suggest(pg_temp.id('r1'), 'hosts')->'options') o where o->>'id' = 'board_stage'), 'true');

  -- ── INBOX ──
  select id into v_kemi from tx_people where who = 'kemi';
  v_alert := public.crm_4847_alert_raise(pg_temp.id('h1'), 'hosts', 'follow_up', 'Reply on WhatsApp: Harmattan P9 Garden', now(),
                                         'p9-test-wa-reply', jsonb_build_object('verb', 'whatsapp', 'thread_id', gen_random_uuid()));
  perform public.crm_4847_alert_notify(v_alert, array['kemi.w74571@test.local'], 'WhatsApp from Harmattan P9 Garden', 'Back from our event now');
  v_inbox := pg_temp.as_('kemi', 'select public.team_inbox(null, 20)::text')::jsonb;
  select m into v_m from jsonb_array_elements(v_inbox->'mentions') m where m->>'source_kind' = 'crm_record' limit 1;
  perform pg_temp.chk('INBOX-1', 'the reply reads back with its kind and channel',
    (v_m->'crm'->>'alert_kind') || '|' || (v_m->'crm'->>'verb'), 'follow_up|whatsapp');
  perform pg_temp.chk('INBOX-2', 'with the card it is about',
    (v_m->'crm'->>'record_id') || '|' || (v_m->'crm'->>'record_name') || '|' || (v_m->'crm'->>'pipeline'),
    pg_temp.id('h1')::text || '|Harmattan P9 Garden|hosts');
  perform pg_temp.chk('INBOX-3', 'and the host''s words', v_m->>'body_excerpt', 'Back from our event now');
  insert into public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
  values ('work_card', gen_random_uuid(), null, v_kemi, 'A plain note', 'https://admin.usemingla.com/#/work-board', 'mention', true);
  v_inbox := pg_temp.as_('kemi', 'select public.team_inbox(null, 20)::text')::jsonb;
  perform pg_temp.chk('INBOX-4', 'a mention that is not a card alert carries crm null',
    (select (m->'crm')::text from jsonb_array_elements(v_inbox->'mentions') m where m->>'body_excerpt' = 'A plain note'), 'null');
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
  if v_all < 28 then raise exception '#4847 P9 stage proof and inbox recorded only % checks', v_all; end if;
  if v_fail > 0 then raise exception '#4847 P9 stage proof and inbox: % of % checks failed', v_fail, v_all; end if;
  raise notice '#4847 P9 stage proof and inbox: % of % checks passed', v_all, v_all;
end;
$r$;

rollback;
