-- Issue #4736 S4 — change a brand's bank country until details are submitted
-- (20290101064736_issue_4736_change_payout_country.sql), on the fully replayed
-- PG17 schema.
-- MINGLA-INVARIANT: I-4736-COUNTRY-CHANGE-BEFORE-SUBMIT | issue #4736 | issue_4736_change_payout_country_internal (service role only, brand owner only) changes brands.payout_country only while nothing was submitted: no Paystack subaccount, no Paystack recipient still in use, no payouts row, and the attached payment account (if any) is the one the caller deleted, has charges and payouts off and no revenue rows; it detaches that account (clearing brands.stripe_connect_id through tg_sync_brand_stripe_cache) and clears the 15-minute setup window; a direct UPDATE stays locked.
--
--   T1  only the brand owner (42501 otherwise); authenticated/anon cannot execute
--   T2  a stale or different deleted-account id is refused (PT409)
--   T3  a direct UPDATE of payout_country stays locked by the derive trigger
--   T4  Stripe -> Paystack inside the 15-minute window: GB -> NG, account
--       detached, stripe_connect_id cleared, NGN / paystack, window cleared
--   T5  Paystack (no subaccount) -> Stripe: NG -> GB, GBP / stripe
--   T6  Stripe -> Stripe: GB -> IE, EUR, old account detached
--   T7  refusals: charges or payouts enabled, a payouts row (SC-4e), a revenue
--       row, a Paystack subaccount, an active recipient; nothing changes
--   T8  an unsupported country aborts the whole change (account still attached)
--   T9  (rework 3, finding 1) an invited brand OWNER (team member, not the
--       account_id) passes the same gate as the edge function; a brand admin
--       is refused by the read-only pre-check BEFORE any partner call
--   T10 (rework 3) the pre-check returns every local refusal read-only and the
--       attached account id; it never writes
--   T11 (rework 3, finding 3) a paid card order refuses (local_money_movement)
--   T12 (rework 4, P1-2) our partner delete is recorded locally:
--       issue_4736_record_partner_account_deleted sets partner_deleted_at, the
--       pre-check reports it, the change RPC detaches with it set, and the
--       round trip GB -> NG -> GB leaves no attached row to revive
--   T13 (rework 7, device P1-A) the mark is about an ACCOUNT: writing a new
--       stripe_account_id on the brand's row (the onboard upsert) clears it, a
--       mark about another account never counts, and the pre-check then sees
--       the new live account as attached and NOT deleted
--
-- FAILS-ON-REVERT: replay without 20290101064736 -> the function is missing and
-- T1 stops; dropping any refusal in the function fails T7; dropping the
-- payments_setup_started_at clear fails T4 (payments_setup_in_progress).
--
-- Demo brand: Harmattan Club (fixture copies only). Everything is rolled back.

\set ON_ERROR_STOP on
begin;

update cron.job set active = false where active;

create temp table t4736_people (who text primary key, id uuid not null, email text not null) on commit drop;
insert into t4736_people values
  ('owner',    '47360000-0000-4000-a000-000000000001', 'owner.c4736@test.local'),
  ('stranger', '47360000-0000-4000-a000-000000000002', 'stranger.c4736@test.local'),
  ('coowner',  '47360000-0000-4000-a000-000000000003', 'coowner.c4736@test.local'),
  ('admin',    '47360000-0000-4000-a000-000000000004', 'admin.c4736@test.local');
insert into auth.users (id, email) select id, email from t4736_people;
insert into public.creator_accounts (id, created_at) select id, now() from t4736_people;

create function pg_temp.uid(p_who text) returns uuid
language sql as $fn$ select id from t4736_people where who = p_who; $fn$;
create function pg_temp.err(p_sql text) returns text
language plpgsql as $fn$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$fn$;
create function pg_temp.expect(p_label text, p_ok boolean, p_detail text default null) returns void
language plpgsql as $fn$
begin
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'FAIL %: %', p_label, COALESCE(p_detail, '');
  END IF;
  RAISE NOTICE 'PASS %', p_label;
end;
$fn$;
create function pg_temp.change(p_brand uuid, p_who text, p_country text, p_deleted text) returns text
language sql as $fn$
  select pg_temp.err(format(
    'select public.issue_4736_change_payout_country_internal(%L::uuid, %L::uuid, %L, %L)',
    p_brand, pg_temp.uid(p_who), p_country, p_deleted));
$fn$;
create function pg_temp.fresh_brand(p_id uuid, p_slug text) returns void
language plpgsql as $fn$
begin
  insert into public.brands (id, account_id, name, slug)
  values (p_id, pg_temp.uid('owner'), 'Harmattan Club ' || p_slug, 'harmattan4736' || p_slug);
  update public.brands set payout_country = 'GB' where id = p_id;
  insert into public.stripe_connect_accounts (brand_id, stripe_account_id, country, default_currency, requirements)
  values (p_id, 'acct_test4736' || p_slug, 'GB', 'GBP', '{}');
end;
$fn$;

-- ── T1 owner only; service role only ─────────────────────────────────────────
select pg_temp.fresh_brand('47360000-0000-4000-b000-000000000001', 'a');
do $t$
declare c text;
begin
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'stranger', 'NG', 'acct_test4736a');
  perform pg_temp.expect('T1 a stranger is refused', c like '42501 forbidden%', c);
  perform pg_temp.expect('T1 authenticated cannot execute',
    NOT has_function_privilege('authenticated', 'public.issue_4736_change_payout_country_internal(uuid,uuid,text,text)', 'EXECUTE'));
  perform pg_temp.expect('T1 anon cannot execute',
    NOT has_function_privilege('anon', 'public.issue_4736_change_payout_country_internal(uuid,uuid,text,text)', 'EXECUTE'));
  perform pg_temp.expect('T1 service_role can execute',
    has_function_privilege('service_role', 'public.issue_4736_change_payout_country_internal(uuid,uuid,text,text)', 'EXECUTE'));
end $t$;

-- ── T2 the deleted account must be the attached one ──────────────────────────
do $t$
declare c text;
begin
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'owner', 'NG', 'acct_someone_else');
  perform pg_temp.expect('T2 different deleted id refused', c like 'PT409 payout_country_locked%', c);
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'owner', 'NG', null);
  perform pg_temp.expect('T2 no deleted id while an account is attached refused', c like 'PT409 payout_country_locked%', c);
end $t$;

-- ── T3 direct UPDATE stays locked ───────────────────────────────────────────
do $t$
declare c text;
begin
  c := pg_temp.err($$update public.brands set payout_country = 'NG' where id = '47360000-0000-4000-b000-000000000001'$$);
  perform pg_temp.expect('T3 direct update locked', c like 'PT409 payout_country_locked%', c);
end $t$;

-- ── T4 Stripe -> Paystack inside the 15-minute window ───────────────────────
do $t$
declare c text; b public.brands%rowtype; d timestamptz;
begin
  update public.brands set payments_setup_started_at = now() - interval '2 minutes'
  where id = '47360000-0000-4000-b000-000000000001';
  select stripe_connect_id into b.stripe_connect_id from public.brands where id = '47360000-0000-4000-b000-000000000001';
  perform pg_temp.expect('T4 fixture: cache mirrors the account', b.stripe_connect_id = 'acct_test4736a', coalesce(b.stripe_connect_id, 'null'));
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'owner', 'ng', 'acct_test4736a');
  perform pg_temp.expect('T4 change accepted', c = 'ok', c);
  select * into b from public.brands where id = '47360000-0000-4000-b000-000000000001';
  perform pg_temp.expect('T4 country NG', b.payout_country = 'NG', b.payout_country);
  perform pg_temp.expect('T4 provider paystack', b.payment_provider = 'paystack', b.payment_provider);
  perform pg_temp.expect('T4 currency NGN', b.default_currency = 'NGN', b.default_currency);
  perform pg_temp.expect('T4 window cleared', b.payments_setup_started_at is null);
  perform pg_temp.expect('T4 stripe_connect_id cleared (as brand-stripe-detach)', b.stripe_connect_id is null, b.stripe_connect_id);
  select detached_at into d from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736a';
  perform pg_temp.expect('T4 old account detached', d is not null);
end $t$;

-- ── T5 Paystack (no subaccount) -> Stripe ───────────────────────────────────
do $t$
declare c text; b public.brands%rowtype;
begin
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'owner', 'GB', null);
  perform pg_temp.expect('T5 change accepted', c = 'ok', c);
  select * into b from public.brands where id = '47360000-0000-4000-b000-000000000001';
  perform pg_temp.expect('T5 country GB / GBP / stripe',
    b.payout_country = 'GB' and b.default_currency = 'GBP' and b.payment_provider = 'stripe',
    concat_ws('/', b.payout_country, b.default_currency, b.payment_provider));
end $t$;

-- ── T6 Stripe -> Stripe ─────────────────────────────────────────────────────
do $t$
declare c text; b public.brands%rowtype; d timestamptz;
begin
  insert into public.stripe_connect_accounts (brand_id, stripe_account_id, country, default_currency, requirements)
  values ('47360000-0000-4000-b000-000000000001', 'acct_test4736a2', 'GB', 'GBP', '{}')
  on conflict (brand_id) do update set stripe_account_id = excluded.stripe_account_id, detached_at = null, country = 'GB';
  c := pg_temp.change('47360000-0000-4000-b000-000000000001', 'owner', 'IE', 'acct_test4736a2');
  perform pg_temp.expect('T6 change accepted', c = 'ok', c);
  select * into b from public.brands where id = '47360000-0000-4000-b000-000000000001';
  perform pg_temp.expect('T6 country IE / EUR', b.payout_country = 'IE' and b.default_currency = 'EUR',
    concat_ws('/', b.payout_country, b.default_currency));
  select detached_at into d from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736a2';
  perform pg_temp.expect('T6 replaced account detached', d is not null);
end $t$;

-- ── T7 refusals once anything was submitted or money moved ──────────────────
select pg_temp.fresh_brand('47360000-0000-4000-b000-000000000002', 'b');
do $t$
declare c text; v text;
begin
  update public.stripe_connect_accounts set charges_enabled = true where stripe_account_id = 'acct_test4736b';
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 charges enabled refused', c like 'PT409 payout_country_locked%', c);
  update public.stripe_connect_accounts set charges_enabled = false, payouts_enabled = true where stripe_account_id = 'acct_test4736b';
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 payouts enabled refused', c like 'PT409 payout_country_locked%', c);
  update public.stripe_connect_accounts set payouts_enabled = false where stripe_account_id = 'acct_test4736b';

  insert into public.mingla_revenue_log (stripe_application_fee_id, currency, stripe_account_id)
  values ('fee_test4736b', 'gbp', 'acct_test4736b');
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 revenue row refused', c like 'PT409 payout_country_locked%', c);
  delete from public.mingla_revenue_log where stripe_application_fee_id = 'fee_test4736b';

  insert into public.payouts (brand_id, stripe_payout_id, amount_cents)
  values ('47360000-0000-4000-b000-000000000002', 'po_test4736b', 1000);
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 payouts row refused (SC-4e)', c like 'PT409 payout_country_locked%', c);
  delete from public.payouts where stripe_payout_id = 'po_test4736b';

  update public.brands set paystack_subaccount_code = 'ACCT_4736' where id = '47360000-0000-4000-b000-000000000002';
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 Paystack subaccount refused', c like 'PT409 payout_country_locked%', c);
  update public.brands set paystack_subaccount_code = null where id = '47360000-0000-4000-b000-000000000002';

  insert into public.brand_paystack_recipients (brand_id, recipient_code, bank_code, account_fingerprint, account_number_masked, account_name, is_active)
  values ('47360000-0000-4000-b000-000000000002', 'RCP_test4736', '058', 'hmac-sha256:' || repeat('a', 64), '••••4736', 'Harmattan Club', true);
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T7 active recipient refused', c like 'PT409 payout_country_locked%', c);
  update public.brand_paystack_recipients set is_active = false where recipient_code = 'RCP_test4736';

  select payout_country into v from public.brands where id = '47360000-0000-4000-b000-000000000002';
  perform pg_temp.expect('T7 country unchanged after every refusal', v = 'GB', v);
  perform pg_temp.expect('T7 account still attached',
    exists (select 1 from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736b' and detached_at is null));
end $t$;

-- ── T8 an unsupported country aborts everything ─────────────────────────────
do $t$
declare c text;
begin
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'ZZ', 'acct_test4736b');
  perform pg_temp.expect('T8 unsupported country refused', c like '22023 payout_country_unsupported%', c);
  perform pg_temp.expect('T8 account still attached after the abort',
    exists (select 1 from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736b' and detached_at is null));
end $t$;

-- ── T9 invited brand owner passes; brand admin refused before any partner call ──
select pg_temp.fresh_brand('47360000-0000-4000-b000-000000000003', 'c');
insert into public.brand_team_members (brand_id, user_id, role, accepted_at, invited_at) values
  ('47360000-0000-4000-b000-000000000003', pg_temp.uid('coowner'), 'brand_owner', now(), now()),
  ('47360000-0000-4000-b000-000000000003', pg_temp.uid('admin'), 'brand_admin', now(), now())
on conflict do nothing;
update public.brand_team_members set accepted_at = coalesce(accepted_at, now()), removed_at = null
where brand_id = '47360000-0000-4000-b000-000000000003';
do $t$
declare c text; v jsonb; b public.brands%rowtype;
begin
  perform pg_temp.expect('T9 fixture: the co-owner is a brand owner, not the account owner',
    public.biz_can_mutate_payouts_for_brand('47360000-0000-4000-b000-000000000003', pg_temp.uid('coowner'))
    and (select account_id from public.brands where id = '47360000-0000-4000-b000-000000000003') <> pg_temp.uid('coowner'));
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000003', pg_temp.uid('admin'), 'IE');
  perform pg_temp.expect('T9 admin refused by the pre-check (forbidden)', v->>'reason' = 'forbidden' and (v->>'ok')::boolean = false, v::text);
  c := pg_temp.change('47360000-0000-4000-b000-000000000003', 'admin', 'IE', 'acct_test4736c');
  perform pg_temp.expect('T9 admin refused by the change RPC too', c like '42501 forbidden%', c);
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000003', pg_temp.uid('coowner'), 'IE');
  perform pg_temp.expect('T9 co-owner passes the pre-check', (v->>'ok')::boolean and v->>'attached_stripe_account_id' = 'acct_test4736c', v::text);
  c := pg_temp.change('47360000-0000-4000-b000-000000000003', 'coowner', 'IE', 'acct_test4736c');
  perform pg_temp.expect('T9 co-owner change accepted (no 42501 after a partner delete)', c = 'ok', c);
  select * into b from public.brands where id = '47360000-0000-4000-b000-000000000003';
  perform pg_temp.expect('T9 co-owner change saved and account detached',
    b.payout_country = 'IE' and b.stripe_connect_id is null
    and exists (select 1 from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736c' and detached_at is not null),
    concat_ws('/', b.payout_country, b.stripe_connect_id));
end $t$;

-- ── T10 the pre-check names every refusal and never writes ─────────────────
do $t$
declare v jsonb; before_c text; after_c text;
begin
  select payout_country into before_c from public.brands where id = '47360000-0000-4000-b000-000000000002';
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000002', pg_temp.uid('owner'), 'IE');
  perform pg_temp.expect('T10 nothing submitted: ok with the attached account',
    (v->>'ok')::boolean and v->>'attached_stripe_account_id' = 'acct_test4736b', v::text);
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000002', pg_temp.uid('owner'), 'ZZ');
  perform pg_temp.expect('T10 unsupported country named', v->>'reason' = 'country_unsupported', v::text);
  insert into public.payouts (brand_id, stripe_payout_id, amount_cents)
  values ('47360000-0000-4000-b000-000000000002', 'po_test4736t10', 1000);
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000002', pg_temp.uid('owner'), 'IE');
  perform pg_temp.expect('T10 payouts row named details_submitted', v->>'reason' = 'details_submitted', v::text);
  delete from public.payouts where stripe_payout_id = 'po_test4736t10';
  update public.stripe_connect_accounts set charges_enabled = true where stripe_account_id = 'acct_test4736b';
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000002', pg_temp.uid('owner'), 'IE');
  perform pg_temp.expect('T10 charges enabled named payment_account_exists', v->>'reason' = 'payment_account_exists', v::text);
  update public.stripe_connect_accounts set charges_enabled = false where stripe_account_id = 'acct_test4736b';
  select payout_country into after_c from public.brands where id = '47360000-0000-4000-b000-000000000002';
  perform pg_temp.expect('T10 the pre-check changed nothing', before_c = after_c and exists (
    select 1 from public.stripe_connect_accounts where stripe_account_id = 'acct_test4736b' and detached_at is null));
  perform pg_temp.expect('T10 authenticated cannot run the pre-check',
    NOT has_function_privilege('authenticated', 'public.issue_4736_payout_country_change_precheck(uuid,uuid,text)', 'EXECUTE')
    and NOT has_function_privilege('authenticated', 'public.issue_4736_payout_country_refusal(uuid,uuid,text,text)', 'EXECUTE'));
end $t$;

-- ── T11 a paid card order refuses ───────────────────────────────────────────
do $t$
declare v jsonb; c text; v_ev uuid := '47360000-0000-4000-c000-000000000001'; v_t timestamptz := now();
begin
  insert into public.events (id, brand_id, title, slug, status, currency)
  values (v_ev, '47360000-0000-4000-b000-000000000002', 'Harmattan Club Night', 'harmattan-4736-night', 'draft', 'GBP');
  insert into public.orders (id, event_id, total_cents, buyer_total_cents, net_subtotal_cents, currency, payment_status,
    payment_method, source, created_at, confirmed_at, list_subtotal_cents, discount_cents, buyer_fees_cents, tax_cents, pricing_source,
    stripe_payment_intent_id)
  values ('47360000-0000-4000-c000-000000000002', v_ev, 2000, 2000, 2000, 'GBP', 'paid', 'online_card', 'legacy', v_t, v_t, 2000, 0, 0, 0,
    'computed_at_checkout', 'pi_test4736');
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000002', pg_temp.uid('owner'), 'IE');
  perform pg_temp.expect('T11 paid order named local_money_movement', v->>'reason' = 'local_money_movement', v::text);
  c := pg_temp.change('47360000-0000-4000-b000-000000000002', 'owner', 'IE', 'acct_test4736b');
  perform pg_temp.expect('T11 the change RPC refuses it too', c like 'PT409 payout_country_locked%', c);
end $t$;

-- ── T12 local proof of our partner delete; round trip GB -> NG -> GB ─────────
select pg_temp.fresh_brand('47360000-0000-4000-b000-000000000004', 'd');
do $t$
declare v jsonb; c text; ok boolean; b public.brands%rowtype; n int;
begin
  ok := public.issue_4736_record_partner_account_deleted('47360000-0000-4000-b000-000000000004', 'acct_test4736d');
  perform pg_temp.expect('T12 the delete is recorded', ok and exists (select 1 from public.stripe_connect_accounts
    where stripe_account_id = 'acct_test4736d' and partner_deleted_at is not null and detached_at is null));
  perform pg_temp.expect('T12 recording is service-role only',
    NOT has_function_privilege('authenticated', 'public.issue_4736_record_partner_account_deleted(uuid,text)', 'EXECUTE'));
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000004', pg_temp.uid('owner'), 'NG');
  perform pg_temp.expect('T12 the pre-check reports our delete', (v->>'ok')::boolean and (v->>'attached_partner_deleted')::boolean, v::text);
  c := pg_temp.change('47360000-0000-4000-b000-000000000004', 'owner', 'NG', 'acct_test4736d');
  perform pg_temp.expect('T12 GB -> NG accepted (the race retry case)', c = 'ok', c);
  c := pg_temp.change('47360000-0000-4000-b000-000000000004', 'owner', 'GB', null);
  perform pg_temp.expect('T12 NG -> GB accepted', c = 'ok', c);
  select * into b from public.brands where id = '47360000-0000-4000-b000-000000000004';
  select count(*) into n from public.stripe_connect_accounts
   where brand_id = '47360000-0000-4000-b000-000000000004' and detached_at is null;
  perform pg_temp.expect('T12 back on GB with no attached account to revive', b.payout_country = 'GB' and n = 0,
    concat_ws('/', b.payout_country, n));
  perform pg_temp.expect('T12 the deleted account stays recorded as ours', exists (select 1 from public.stripe_connect_accounts
    where stripe_account_id = 'acct_test4736d' and partner_deleted_at is not null and detached_at is not null));
  perform pg_temp.expect('T12 the change RPC records its own detach too (T9 account)', exists (select 1 from public.stripe_connect_accounts
    where stripe_account_id = 'acct_test4736c' and partner_deleted_at is not null and detached_at is not null));
end $t$;

-- ── T13 a new account on the same row clears the old mark ──────────────────
do $t$
declare v jsonb; r public.stripe_connect_accounts%rowtype;
begin
  -- Brand d is on GB with no attached row (T12). Onboarding writes a new
  -- live account onto the brand's one row (upsert on brand_id).
  update public.stripe_connect_accounts
     set stripe_account_id = 'acct_test4736d_new', detached_at = null, country = 'GB'
   where brand_id = '47360000-0000-4000-b000-000000000004';
  select * into r from public.stripe_connect_accounts where brand_id = '47360000-0000-4000-b000-000000000004';
  perform pg_temp.expect('T13 the new account carries no deleted mark',
    r.partner_deleted_at is null and r.partner_deleted_account_id is null, concat_ws('/', r.partner_deleted_at, r.partner_deleted_account_id));
  perform pg_temp.expect('T13 the SQL rule says not deleted', not public.issue_4736_sca_deleted_by_mingla(r));
  update public.brands set payout_country = 'GB' where id = '47360000-0000-4000-b000-000000000004' and payout_country is distinct from 'GB';
  v := public.issue_4736_payout_country_change_precheck('47360000-0000-4000-b000-000000000004', pg_temp.uid('owner'), 'IE');
  perform pg_temp.expect('T13 the pre-check sees the live account, not a deleted one',
    v->>'attached_stripe_account_id' = 'acct_test4736d_new' and (v->>'attached_partner_deleted')::boolean = false, v::text);
  -- A mark about another account never counts (belt and braces beside the trigger).
  r.partner_deleted_at := now(); r.partner_deleted_account_id := 'acct_someone_else';
  perform pg_temp.expect('T13 a mark about another account does not count', not public.issue_4736_sca_deleted_by_mingla(r));
  -- Recording a delete of THIS account does count.
  perform public.issue_4736_record_partner_account_deleted('47360000-0000-4000-b000-000000000004', 'acct_test4736d_new');
  select * into r from public.stripe_connect_accounts where brand_id = '47360000-0000-4000-b000-000000000004';
  perform pg_temp.expect('T13 recording this account marks it', public.issue_4736_sca_deleted_by_mingla(r)
    and r.partner_deleted_account_id = 'acct_test4736d_new');
end $t$;

rollback;
