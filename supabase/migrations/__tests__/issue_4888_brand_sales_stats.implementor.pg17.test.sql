-- Issue #4888 Slice B1: public.biz_brand_sales_stats(uuid[]) -- implementor suite. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4888-BRAND-SALES-STATS-SERVER-SUM | issue #4888 | biz_brand_sales_stats returns per (brand, currency) lifetime revenue, last-7-days revenue and attendees only for brands the caller can read, with the same rules as the client aggregate it replaces; anon cannot execute it.
--
--   MEMBER     the brand owner gets exactly the fixture's totals: failed / cancelled / refunded orders
--              skipped; partial refunds netted; pending kept (the client kept them); the 7-day window;
--              live-ticket admits (admits_count) else line quantities when no live ticket; a no-currency
--              order counts attendees only; orders on a deleted event never count.
--   STRANGER   a signed-in non-member gets 0 rows, even when passing the brand id.
--   MIXED      a member passing their brand plus a stranger's brand gets only their own brand's rows.
--   ANON       anon cannot execute the function.
--   SHAPE      SECURITY DEFINER, STABLE, search_path pinned.
--
-- FAILS-ON-REVERT: drop the membership check and STRANGER fails; drop `e.deleted_at IS NULL` and
-- MEMBER's attendees / revenue fail; drop the admits rule and MEMBER's attendees fail.

\set ON_ERROR_STOP on
begin;

set local session_replication_role = replica;
insert into auth.users (id, email) values
  ('48880000-0000-4000-8000-000000000001', 'issue4888-owner@mingla.test'),
  ('48880000-0000-4000-8000-000000000002', 'issue4888-stranger@mingla.test');
insert into public.creator_accounts (id) values
  ('48880000-0000-4000-8000-000000000001'),
  ('48880000-0000-4000-8000-000000000002');
insert into public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider, payment_country) values
  ('48880000-0000-4000-8100-000000000001', '48880000-0000-4000-8000-000000000001', 'Harmattan Club test', 'issue-4888-harmattan', 'GBP', 'GBP', 'stripe', 'GB'),
  ('48880000-0000-4000-8100-000000000002', '48880000-0000-4000-8000-000000000002', 'Lantern Room test', 'issue-4888-lantern', 'GBP', 'GBP', 'stripe', 'GB');
insert into public.events (id, brand_id, title, slug, status, published_at, visibility, deleted_at) values
  ('48880000-0000-4000-8200-000000000001', '48880000-0000-4000-8100-000000000001', 'Live night', 'issue-4888-live', 'live', now(), 'public', null),
  ('48880000-0000-4000-8200-000000000002', '48880000-0000-4000-8100-000000000001', 'Deleted night', 'issue-4888-deleted', 'scheduled', now(), 'public', now()),
  ('48880000-0000-4000-8200-000000000003', '48880000-0000-4000-8100-000000000002', 'Lantern night', 'issue-4888-lantern-night', 'scheduled', now(), 'public', null);
insert into public.ticket_types (id, event_id, name, price_cents, is_free, currency, quantity_total, is_unlimited) values
  ('48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'Standard', 500, false, 'GBP', 500, false),
  ('48880000-0000-4000-8300-000000000002', '48880000-0000-4000-8200-000000000002', 'Standard', 500, false, 'GBP', 500, false),
  ('48880000-0000-4000-8300-000000000003', '48880000-0000-4000-8200-000000000003', 'Standard', 500, false, 'GBP', 500, false);

-- Orders on the live event (brand 1):
--  o1 paid 1000 GBP, 1 day old, 2 live tickets (admits 1 each)          -> rev 1000, 7d 1000, att 2
--  o2 partial_refund 3000 GBP, refunded 1000, 2 days old, 1 ticket admits 3 + 1 void -> rev 2000, 7d 2000, att 3
--  o3 refunded 5000 GBP (skipped)
--  o4 failed 5000 GBP (skipped)    o5 cancelled 5000 GBP (skipped)
--  o6 paid 4000 GBP, 10 days old, 4 line qty, all tickets void (fallback) -> rev 4000, 7d 0, att 4
--  o7 pending 700 GBP, 1 hour old, 1 live 'used' ticket admits 1         -> rev 700, 7d 700, att 1
--  o8 paid 0, no currency (free), 3 line qty, no tickets                 -> att 3, no revenue
--  o9 paid 900 NGN, 1 day old, 1 'transferred' ticket                    -> NGN rev 900, 7d 900, att 1
-- Deleted event (brand 1):  o10 paid 9999 GBP, 5 tickets -> never counts.
-- Brand 2 (stranger's):     o11 paid 1234 GBP, 1 ticket.
insert into public.orders (id, event_id, buyer_email, buyer_phone_e164, payment_status, payment_method, total_cents, refunded_amount_cents, currency, created_at) values
  ('48880000-0000-4000-8700-000000000001', '48880000-0000-4000-8200-000000000001', 'b1@mingla.test', '+447700904888', 'paid',           'online_card', 1000, 0,    'GBP', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000002', '48880000-0000-4000-8200-000000000001', 'b2@mingla.test', '+447700904888', 'partial_refund', 'online_card', 3000, 1000, 'GBP', now() - interval '2 days'),
  ('48880000-0000-4000-8700-000000000003', '48880000-0000-4000-8200-000000000001', 'b3@mingla.test', '+447700904888', 'refunded',       'online_card', 5000, 5000, 'GBP', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000004', '48880000-0000-4000-8200-000000000001', 'b4@mingla.test', '+447700904888', 'failed',         'online_card', 5000, 0,    'GBP', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000005', '48880000-0000-4000-8200-000000000001', 'b5@mingla.test', '+447700904888', 'cancelled',      'online_card', 5000, 0,    'GBP', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000006', '48880000-0000-4000-8200-000000000001', 'b6@mingla.test', '+447700904888', 'paid',           'online_card', 4000, 0,    'GBP', now() - interval '10 days'),
  ('48880000-0000-4000-8700-000000000007', '48880000-0000-4000-8200-000000000001', 'b7@mingla.test', '+447700904888', 'pending',        'online_card', 700,  0,    'GBP', now() - interval '1 hour'),
  ('48880000-0000-4000-8700-000000000008', '48880000-0000-4000-8200-000000000001', 'b8@mingla.test', '+447700904888', 'paid',           'free',        0,    0,    null,  now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000009', '48880000-0000-4000-8200-000000000001', 'b9@mingla.test', '+447700904888', 'paid',           'online_card', 900,  0,    'ngn', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000010', '48880000-0000-4000-8200-000000000002', 'b10@mingla.test', '+447700904888','paid',           'online_card', 9999, 0,    'GBP', now() - interval '1 day'),
  ('48880000-0000-4000-8700-000000000011', '48880000-0000-4000-8200-000000000003', 'b11@mingla.test', '+447700904888','paid',           'online_card', 1234, 0,    'GBP', now() - interval '1 day');
insert into public.order_line_items (order_id, ticket_type_id, quantity, unit_price_cents, total_cents) values
  ('48880000-0000-4000-8700-000000000001', '48880000-0000-4000-8300-000000000001', 2, 500, 1000),
  ('48880000-0000-4000-8700-000000000002', '48880000-0000-4000-8300-000000000001', 2, 1500, 3000),
  ('48880000-0000-4000-8700-000000000006', '48880000-0000-4000-8300-000000000001', 4, 1000, 4000),
  ('48880000-0000-4000-8700-000000000007', '48880000-0000-4000-8300-000000000001', 1, 700, 700),
  ('48880000-0000-4000-8700-000000000008', '48880000-0000-4000-8300-000000000001', 3, 0, 0),
  ('48880000-0000-4000-8700-000000000009', '48880000-0000-4000-8300-000000000001', 1, 900, 900),
  ('48880000-0000-4000-8700-000000000010', '48880000-0000-4000-8300-000000000002', 5, 2000, 9999),
  ('48880000-0000-4000-8700-000000000011', '48880000-0000-4000-8300-000000000003', 1, 1234, 1234);
insert into public.tickets (order_id, ticket_type_id, event_id, qr_code, status, admits_count) values
  ('48880000-0000-4000-8700-000000000001', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-1a', 'valid', 1),
  ('48880000-0000-4000-8700-000000000001', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-1b', 'valid', 1),
  ('48880000-0000-4000-8700-000000000002', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-2a', 'valid', 3),
  ('48880000-0000-4000-8700-000000000002', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-2b', 'void', 1),
  ('48880000-0000-4000-8700-000000000006', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-6a', 'void', 1),
  ('48880000-0000-4000-8700-000000000006', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-6b', 'refunded', 1),
  ('48880000-0000-4000-8700-000000000007', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-7a', 'used', 1),
  ('48880000-0000-4000-8700-000000000009', '48880000-0000-4000-8300-000000000001', '48880000-0000-4000-8200-000000000001', 'qr-4888-9a', 'transferred', 1),
  ('48880000-0000-4000-8700-000000000010', '48880000-0000-4000-8300-000000000002', '48880000-0000-4000-8200-000000000002', 'qr-4888-10a', 'valid', 5),
  ('48880000-0000-4000-8700-000000000011', '48880000-0000-4000-8300-000000000003', '48880000-0000-4000-8200-000000000003', 'qr-4888-11a', 'valid', 1);
set local session_replication_role = origin;

create temp table t4888_rows (who text, brand_id uuid, currency text, rev_cents bigint, rev7d_cents bigint, attendees bigint) on commit drop;
grant all on t4888_rows to authenticated;

create function pg_temp.stats_as(p_who text, p_user uuid, p_brand_ids uuid[]) returns void
language plpgsql as $fn$
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  insert into t4888_rows
    select p_who, s.brand_id, s.currency, s.rev_cents, s.rev7d_cents, s.attendees
    from public.biz_brand_sales_stats(p_brand_ids) s;
  reset role;
end;
$fn$;

select pg_temp.stats_as('owner', '48880000-0000-4000-8000-000000000001', array['48880000-0000-4000-8100-000000000001']::uuid[]);
select pg_temp.stats_as('stranger', '48880000-0000-4000-8000-000000000002', array['48880000-0000-4000-8100-000000000001']::uuid[]);
select pg_temp.stats_as('mixed', '48880000-0000-4000-8000-000000000001',
  array['48880000-0000-4000-8100-000000000001', '48880000-0000-4000-8100-000000000002', null]::uuid[]);

do $test$
declare
  v_brand constant uuid := '48880000-0000-4000-8100-000000000001';
  r record;
  v_att bigint;
begin
  -- MEMBER: GBP row
  select * into r from t4888_rows where who = 'owner' and currency = 'GBP';
  if r is null then raise exception 'MEMBER: no GBP row'; end if;
  if r.rev_cents <> 1000 + 2000 + 4000 + 700 then raise exception 'MEMBER: GBP rev % <> 7700', r.rev_cents; end if;
  if r.rev7d_cents <> 1000 + 2000 + 700 then raise exception 'MEMBER: GBP rev7d % <> 3700', r.rev7d_cents; end if;
  if r.attendees <> 2 + 3 + 4 + 1 then raise exception 'MEMBER: GBP attendees % <> 10', r.attendees; end if;
  -- MEMBER: NGN row (lower-case currency normalised)
  select * into r from t4888_rows where who = 'owner' and currency = 'NGN';
  if r is null or r.rev_cents <> 900 or r.rev7d_cents <> 900 or r.attendees <> 1 then
    raise exception 'MEMBER: NGN row wrong: %', r;
  end if;
  -- MEMBER: the no-currency order counts attendees only
  select * into r from t4888_rows where who = 'owner' and currency is null;
  if r is null or r.rev_cents <> 0 or r.rev7d_cents <> 0 or r.attendees <> 3 then
    raise exception 'MEMBER: null-currency row wrong: %', r;
  end if;
  select sum(attendees) into v_att from t4888_rows where who = 'owner';
  if v_att <> 14 then raise exception 'MEMBER: total attendees % <> 14 (deleted event leaked?)', v_att; end if;
  if (select count(*) from t4888_rows where who = 'owner') <> 3 then raise exception 'MEMBER: expected 3 rows'; end if;
  if exists (select 1 from t4888_rows where who = 'owner' and brand_id <> v_brand) then
    raise exception 'MEMBER: a row for another brand';
  end if;

  -- STRANGER: nothing, even with the id.
  if exists (select 1 from t4888_rows where who = 'stranger') then
    raise exception 'STRANGER: a non-member read brand totals';
  end if;

  -- MIXED: only the caller's brand; same totals as alone.
  if exists (select 1 from t4888_rows where who = 'mixed' and brand_id <> v_brand) then
    raise exception 'MIXED: the stranger brand leaked';
  end if;
  if (select sum(attendees) from t4888_rows where who = 'mixed') <> 14 then
    raise exception 'MIXED: totals differ from the single-brand call';
  end if;

  -- ANON: no EXECUTE (checked through the catalogue: on the local PG17 image a denied call made
  -- under `set role anon` crashes the backend for ANY revoked function, so it is not exercised).
  if has_function_privilege('anon', 'public.biz_brand_sales_stats(uuid[])', 'execute') then
    raise exception 'ANON: anon holds EXECUTE on biz_brand_sales_stats';
  end if;
  if has_function_privilege('public', 'public.biz_brand_sales_stats(uuid[])', 'execute') then
    raise exception 'ANON: PUBLIC holds EXECUTE on biz_brand_sales_stats';
  end if;

  -- SHAPE
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.biz_brand_sales_stats(uuid[])'::regprocedure
      and p.prosecdef and p.provolatile = 's'
      and p.proconfig @> array['search_path=public, pg_temp']
  ) then
    raise exception 'SHAPE: not SECURITY DEFINER / STABLE / pinned search_path';
  end if;
  if not has_function_privilege('authenticated', 'public.biz_brand_sales_stats(uuid[])', 'execute') then
    raise exception 'SHAPE: authenticated lacks EXECUTE';
  end if;
  raise notice '#4888 biz_brand_sales_stats: MEMBER, STRANGER, MIXED, ANON, SHAPE all pass';
end;
$test$;

rollback;
