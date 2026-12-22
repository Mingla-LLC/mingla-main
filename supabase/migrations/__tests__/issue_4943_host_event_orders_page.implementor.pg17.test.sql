-- Issue #4943 (Host order list): public.biz_event_orders_page -- implementor suite. Everything rolls back.
--
-- MINGLA-INVARIANT: I-4943-HOST-EVENT-ORDERS-PAGE | issue #4943 | biz_event_orders_page returns, for a brand team member who can read the event's orders, exactly the rows and embeds the row-security read of orders + experience_meeting_points + ticket_type_links + events!inner + tickets(ticket_event_dates) + order_line_items(ticket_types) + refunds(refund_line_items) returned, keyset-paged newest first; anyone else gets zero rows; anon cannot execute it.
--
--   PARITY     owner, finance manager, event manager and scanner: every page joined together equals,
--              byte for byte (jsonb), the same read done the old way under row security
--              (pg_temp.legacy_orders, run as that user). Covers refunds visible only to payment
--              managers or their initiator, link labels only for event_manager and above, a
--              deleted ticket type showing as null, ticket dates, meeting points.
--   SHAPE      explicit checks on top of parity: the owner sees o1's refund and its line; the event
--              manager sees o1 with NO refunds but sees the refund they initiated on o2; the scanner
--              sees no refunds and no link label; the deleted ticket type is null; ticket dates and
--              the meeting point are present; party_lead_name comes from metadata; the payout
--              anchor event_date_id is on o1 and null on o3 (issue #3281, 20290317003281).
--   ISOLATION  another brand's owner, a signed-in stranger, a venue_staff member (rank below read),
--              a non-member buyer of one order, and a caller with no user id all get ZERO rows for
--              the event; the owner gets zero for their deleted event and for another brand's event.
--   PAGING     page size 2 over 10 orders (five share one created_at): 5 pages, no duplicate, no gap,
--              strictly (created_at DESC, id DESC); a half cursor raises 22023; p_limit 0 / NULL clamp.
--   ANON/SHAPE anon and PUBLIC hold no EXECUTE; SECURITY DEFINER, STABLE, search_path pinned.
--
-- FAILS-ON-REVERT: drop the membership check and ISOLATION fails; drop the refund filter and the event
-- manager / scanner PARITY and SHAPE checks fail; drop the link-rank filter and the scanner checks
-- fail; drop the id tie-break and PAGING fails.

\set ON_ERROR_STOP on
begin;

set local session_replication_role = replica;
insert into auth.users (id, email) values
  ('49430000-0000-4000-8000-000000000001', 'issue4943-owner@mingla.test'),
  ('49430000-0000-4000-8000-000000000002', 'issue4943-finance@mingla.test'),
  ('49430000-0000-4000-8000-000000000003', 'issue4943-eventmgr@mingla.test'),
  ('49430000-0000-4000-8000-000000000004', 'issue4943-scanner@mingla.test'),
  ('49430000-0000-4000-8000-000000000005', 'issue4943-venuestaff@mingla.test'),
  ('49430000-0000-4000-8000-000000000006', 'issue4943-otherowner@mingla.test'),
  ('49430000-0000-4000-8000-000000000007', 'issue4943-stranger@mingla.test'),
  ('49430000-0000-4000-8000-000000000008', 'issue4943-buyer@mingla.test');
insert into public.creator_accounts (id) values
  ('49430000-0000-4000-8000-000000000001'),
  ('49430000-0000-4000-8000-000000000006');
insert into public.brands (id, account_id, name, slug, default_currency, pricing_currency, payment_provider, payment_country) values
  ('49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000001', 'Harmattan Club test', 'issue-4943-harmattan', 'GBP', 'GBP', 'stripe', 'GB'),
  ('49430000-0000-4000-8100-000000000002', '49430000-0000-4000-8000-000000000006', 'Lantern Room test', 'issue-4943-lantern', 'GBP', 'GBP', 'stripe', 'GB');
insert into public.brand_team_members (brand_id, user_id, role, accepted_at) values
  ('49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000002', 'finance_manager', now()),
  ('49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000003', 'event_manager', now()),
  ('49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000004', 'scanner', now()),
  ('49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000005', 'venue_staff', now());
insert into public.events (id, brand_id, created_by, title, slug, status, published_at, visibility, deleted_at) values
  ('49430000-0000-4000-8200-000000000001', '49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000001', 'Live night', 'issue-4943-live', 'live', now(), 'public', null),
  ('49430000-0000-4000-8200-000000000002', '49430000-0000-4000-8100-000000000001', '49430000-0000-4000-8000-000000000001', 'Deleted night', 'issue-4943-deleted', 'scheduled', now(), 'public', now()),
  ('49430000-0000-4000-8200-000000000003', '49430000-0000-4000-8100-000000000002', '49430000-0000-4000-8000-000000000006', 'Lantern night', 'issue-4943-lantern-night', 'scheduled', now(), 'public', null);
insert into public.ticket_types (id, event_id, name, price_cents, is_free, currency, quantity_total, is_unlimited, deleted_at) values
  ('49430000-0000-4000-8300-000000000001', '49430000-0000-4000-8200-000000000001', 'Standard', 500, false, 'GBP', 500, false, null),
  ('49430000-0000-4000-8300-000000000002', '49430000-0000-4000-8200-000000000001', 'Retired tier', 500, false, 'GBP', 500, false, now()),
  ('49430000-0000-4000-8300-000000000003', '49430000-0000-4000-8200-000000000002', 'Standard', 500, false, 'GBP', 500, false, null),
  ('49430000-0000-4000-8300-000000000004', '49430000-0000-4000-8200-000000000003', 'Standard', 500, false, 'GBP', 500, false, null);
insert into public.event_dates (id, event_id, start_at, end_at) values
  ('49430000-0000-4000-8400-000000000001', '49430000-0000-4000-8200-000000000001', now() + interval '1 day', now() + interval '1 day 3 hours'),
  ('49430000-0000-4000-8400-000000000002', '49430000-0000-4000-8200-000000000001', now() + interval '2 days', now() + interval '2 days 3 hours');
insert into public.ticket_type_links (id, event_id, brand_id, ticket_type_id, kind, label, party_max, token_nonce, token_hash, created_by) values
  ('49430000-0000-4000-8500-000000000001', '49430000-0000-4000-8200-000000000001', '49430000-0000-4000-8100-000000000001',
   '49430000-0000-4000-8300-000000000001', 'guest_list', 'Friends list', 4,
   decode(md5('49430000-0000-4000-8500-000000000001'), 'hex'),
   encode(sha256(convert_to('issue-4943-link', 'UTF8')), 'hex'),
   '49430000-0000-4000-8000-000000000001');

-- Ten orders on the live event. o3..o7 share one created_at (keyset tie-break on id).
insert into public.orders (id, event_id, buyer_user_id, buyer_email, buyer_name, buyer_phone_e164, source, payment_status, payment_method,
                           total_cents, refunded_amount_cents, currency, created_at, ticket_link_id, metadata) values
  ('49430000-0000-4000-8700-000000000001', '49430000-0000-4000-8200-000000000001', null, 'b1@mingla.test', 'Ada', '+447700904943', 'online_checkout', 'partial_refund', 'online_card', 1000, 500, 'GBP', '2026-12-01 10:00:00+00', '49430000-0000-4000-8500-000000000001', '{"party_lead_name":"Ada Lead"}'),
  ('49430000-0000-4000-8700-000000000002', '49430000-0000-4000-8200-000000000001', null, 'b2@mingla.test', 'Bo',  '+447700904943', 'online_checkout', 'partial_refund', 'online_card', 2000, 500, 'GBP', '2026-12-01 11:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000003', '49430000-0000-4000-8200-000000000001', null, 'b3@mingla.test', 'C3',  '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 12:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000004', '49430000-0000-4000-8200-000000000001', null, 'b4@mingla.test', 'C4',  '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 12:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000005', '49430000-0000-4000-8200-000000000001', null, 'b5@mingla.test', 'C5',  '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 12:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000006', '49430000-0000-4000-8200-000000000001', null, 'b6@mingla.test', 'C6',  '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 12:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000007', '49430000-0000-4000-8200-000000000001', null, 'b7@mingla.test', 'C7',  '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 12:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000008', '49430000-0000-4000-8200-000000000001', null, 'b8@mingla.test', 'Old', '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 13:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000009', '49430000-0000-4000-8200-000000000001', '49430000-0000-4000-8000-000000000008', 'buyer@mingla.test', 'Buyer', '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 14:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000010', '49430000-0000-4000-8200-000000000001', null, 'b10@mingla.test', 'Meet', '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 15:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000011', '49430000-0000-4000-8200-000000000002', null, 'b11@mingla.test', 'Gone', '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 10:00:00+00', null, '{}'),
  ('49430000-0000-4000-8700-000000000012', '49430000-0000-4000-8200-000000000003', null, 'b12@mingla.test', 'Other', '+447700904943', 'online_checkout', 'paid', 'online_card', 500, 0, 'GBP', '2026-12-01 10:00:00+00', null, '{}');
insert into public.order_line_items (id, order_id, ticket_type_id, quantity, unit_price_cents, total_cents) values
  ('49430000-0000-4000-8800-000000000001', '49430000-0000-4000-8700-000000000001', '49430000-0000-4000-8300-000000000001', 2, 500, 1000),
  ('49430000-0000-4000-8800-000000000002', '49430000-0000-4000-8700-000000000002', '49430000-0000-4000-8300-000000000001', 4, 500, 2000),
  ('49430000-0000-4000-8800-000000000003', '49430000-0000-4000-8700-000000000003', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000004', '49430000-0000-4000-8700-000000000004', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000005', '49430000-0000-4000-8700-000000000005', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000006', '49430000-0000-4000-8700-000000000006', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000007', '49430000-0000-4000-8700-000000000007', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000008', '49430000-0000-4000-8700-000000000008', '49430000-0000-4000-8300-000000000002', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000009', '49430000-0000-4000-8700-000000000009', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000010', '49430000-0000-4000-8700-000000000010', '49430000-0000-4000-8300-000000000001', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000011', '49430000-0000-4000-8700-000000000011', '49430000-0000-4000-8300-000000000003', 1, 500, 500),
  ('49430000-0000-4000-8800-000000000012', '49430000-0000-4000-8700-000000000012', '49430000-0000-4000-8300-000000000004', 1, 500, 500);
insert into public.tickets (id, order_id, ticket_type_id, event_id, qr_code, status, admits_count, created_at) values
  ('49430000-0000-4000-8900-000000000001', '49430000-0000-4000-8700-000000000001', '49430000-0000-4000-8300-000000000001', '49430000-0000-4000-8200-000000000001', 'qr-4943-1a', 'valid', 1, '2026-12-01 10:00:01+00'),
  ('49430000-0000-4000-8900-000000000002', '49430000-0000-4000-8700-000000000001', '49430000-0000-4000-8300-000000000001', '49430000-0000-4000-8200-000000000001', 'qr-4943-1b', 'refunded', 1, '2026-12-01 10:00:02+00'),
  ('49430000-0000-4000-8900-000000000009', '49430000-0000-4000-8700-000000000009', '49430000-0000-4000-8300-000000000001', '49430000-0000-4000-8200-000000000001', 'qr-4943-9a', 'used', 2, '2026-12-01 14:00:01+00'),
  ('49430000-0000-4000-8900-000000000012', '49430000-0000-4000-8700-000000000012', '49430000-0000-4000-8300-000000000004', '49430000-0000-4000-8200-000000000003', 'qr-4943-12a', 'valid', 1, '2026-12-01 10:00:01+00');
insert into public.ticket_event_dates (ticket_id, event_date_id) values
  ('49430000-0000-4000-8900-000000000001', '49430000-0000-4000-8400-000000000001'),
  ('49430000-0000-4000-8900-000000000001', '49430000-0000-4000-8400-000000000002'),
  ('49430000-0000-4000-8900-000000000009', '49430000-0000-4000-8400-000000000002');
-- o1: a refund the finance manager made; o2: one the finance manager made and one the event manager made.
insert into public.refunds (id, order_id, amount_cents, currency, status, reason, initiated_by, processed_at, created_at,
                            application_fee_refund_status, application_fee_refunded_cents) values
  ('49430000-0000-4000-8a00-000000000001', '49430000-0000-4000-8700-000000000001', 500, 'GBP', 'succeeded', 'Buyer could not come', '49430000-0000-4000-8000-000000000002', '2026-12-02 10:00:00+00', '2026-12-02 10:00:00+00', 'not_applicable', 0),
  ('49430000-0000-4000-8a00-000000000002', '49430000-0000-4000-8700-000000000002', 300, 'GBP', 'succeeded', 'Partial goodwill refund', '49430000-0000-4000-8000-000000000002', '2026-12-02 11:00:00+00', '2026-12-02 11:00:00+00', 'not_applicable', 0),
  ('49430000-0000-4000-8a00-000000000003', '49430000-0000-4000-8700-000000000002', 200, 'GBP', 'succeeded', 'Second goodwill refund', '49430000-0000-4000-8000-000000000003', '2026-12-02 12:00:00+00', '2026-12-02 12:00:00+00', 'not_applicable', 0);
insert into public.refund_line_items (refund_id, order_line_item_id, ticket_type_id, quantity, amount_cents) values
  ('49430000-0000-4000-8a00-000000000001', '49430000-0000-4000-8800-000000000001', '49430000-0000-4000-8300-000000000001', 1, 500),
  ('49430000-0000-4000-8a00-000000000003', '49430000-0000-4000-8800-000000000002', '49430000-0000-4000-8300-000000000001', 1, 200);
insert into public.experience_meeting_points (order_id, event_id, meeting_point, sent_at, sent_by, source, revision) values
  ('49430000-0000-4000-8700-000000000010', '49430000-0000-4000-8200-000000000001', 'North gate, under the clock', '2026-12-03 09:00:00+00', '49430000-0000-4000-8000-000000000001', 'order', 2);
-- issue #3281 (20290317003281): o1 carries a payout anchor; the others none.
update public.orders set event_date_id = '49430000-0000-4000-8400-000000000002'
 where id = '49430000-0000-4000-8700-000000000001';
set local session_replication_role = origin;

-- The OLD read, exactly as PostgREST ran it: plain joins, every table under its own row security
-- (this function is SECURITY INVOKER and is called as the user). Same embed ordering as the RPC.
create function pg_temp.legacy_orders(p_event uuid) returns jsonb
language sql stable as $fn$
  select coalesce(jsonb_agg(x.row_json order by x.created_at desc, x.id desc), '[]'::jsonb)
  from (
    select o.id, o.created_at,
      jsonb_build_object(
        'id', o.id, 'event_id', o.event_id, 'buyer_email', o.buyer_email, 'buyer_name', o.buyer_name,
        'buyer_phone', o.buyer_phone, 'buyer_phone_e164', o.buyer_phone_e164, 'total_cents', o.total_cents,
        'list_subtotal_cents', o.list_subtotal_cents, 'net_subtotal_cents', o.net_subtotal_cents,
        'discount_cents', o.discount_cents, 'buyer_fees_cents', o.buyer_fees_cents, 'tax_cents', o.tax_cents,
        'buyer_total_cents', o.buyer_total_cents, 'currency', o.currency, 'payment_method', o.payment_method,
        'door_payment_method', o.door_payment_method, 'stripe_payment_method_type', o.stripe_payment_method_type,
        'payment_status', o.payment_status, 'confirmed_at', o.confirmed_at, 'booked_start_at', o.booked_start_at,
        'event_date_id', o.event_date_id)
      || jsonb_build_object(
        'created_at', o.created_at, 'cancelled_at', o.cancelled_at, 'cancelled_by', o.cancelled_by,
        'cancellation_reason', o.cancellation_reason, 'refunded_amount_cents', o.refunded_amount_cents,
        'stripe_application_fee_amount_cents', o.stripe_application_fee_amount_cents,
        'pricing_breakdown', o.pricing_breakdown, 'source', o.source, 'comp_reason', o.comp_reason,
        'comp_party_lead_order_id', o.comp_party_lead_order_id, 'ticket_link_id', o.ticket_link_id,
        'ticket_link_signup_id', o.ticket_link_signup_id, 'party_lead_name', o.metadata ->> 'party_lead_name',
        'events', (select jsonb_build_object('brand_id', e.brand_id) from public.events e where e.id = o.event_id))
      || jsonb_build_object(
        'experience_meeting_points', (select jsonb_build_object('meeting_point', mp.meeting_point, 'sent_at', mp.sent_at, 'revision', mp.revision)
                                      from public.experience_meeting_points mp where mp.order_id = o.id),
        'ticket_type_links', (select jsonb_build_object('label', l.label) from public.ticket_type_links l where l.id = o.ticket_link_id),
        'tickets', coalesce((select jsonb_agg(jsonb_build_object(
            'id', t.id, 'ticket_type_id', t.ticket_type_id, 'admits_count', t.admits_count, 'status', t.status, 'used_at', t.used_at,
            'ticket_event_dates', coalesce((select jsonb_agg(jsonb_build_object('event_date_id', ted.event_date_id) order by ted.event_date_id)
                                            from public.ticket_event_dates ted where ted.ticket_id = t.id), '[]'::jsonb))
            order by t.created_at, t.id) from public.tickets t where t.order_id = o.id), '[]'::jsonb),
        'order_line_items', coalesce((select jsonb_agg(jsonb_build_object(
            'id', li.id, 'ticket_type_id', li.ticket_type_id, 'quantity', li.quantity, 'unit_price_cents', li.unit_price_cents,
            'list_unit_price_cents', li.list_unit_price_cents, 'discount_cents', li.discount_cents, 'total_cents', li.total_cents,
            'free_with_line_item_id', li.free_with_line_item_id,
            'ticket_types', (select jsonb_build_object('name', tt.name, 'is_free', tt.is_free) from public.ticket_types tt where tt.id = li.ticket_type_id))
            order by li.id) from public.order_line_items li where li.order_id = o.id), '[]'::jsonb),
        'refunds', coalesce((select jsonb_agg(jsonb_build_object(
            'id', r.id, 'amount_cents', r.amount_cents, 'currency', r.currency, 'reason', r.reason, 'status', r.status,
            'processed_at', r.processed_at, 'created_at', r.created_at, 'stripe_refund_id', r.stripe_refund_id,
            'application_fee_refunded_cents', r.application_fee_refunded_cents,
            'application_fee_refund_status', r.application_fee_refund_status,
            'refund_line_items', coalesce((select jsonb_agg(jsonb_build_object(
                'order_line_item_id', rli.order_line_item_id, 'ticket_type_id', rli.ticket_type_id,
                'quantity', rli.quantity, 'amount_cents', rli.amount_cents) order by rli.created_at, rli.id)
              from public.refund_line_items rli where rli.refund_id = r.id), '[]'::jsonb))
            order by r.created_at, r.id) from public.refunds r where r.order_id = o.id), '[]'::jsonb)
      ) as row_json
    from public.orders o
    where o.event_id = p_event
      and exists (select 1 from public.events e where e.id = o.event_id)  -- events!inner
  ) x;
$fn$;

create temp table t4943_out (who text, kind text, page int, pos int, row_json jsonb) on commit drop;
grant all on t4943_out to authenticated;

-- Runs as p_user (NULL = signed-in role with no user id): the legacy read, then every RPC page.
create function pg_temp.run_as(p_who text, p_user uuid, p_event uuid, p_page_size int) returns void
language plpgsql as $fn$
declare
  v_page int := 0;
  v_ts timestamptz := null;
  v_id uuid := null;
  v_n int;
  r record;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_user is null then '{"role":"authenticated"}'
         else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  insert into t4943_out select p_who, 'legacy', 0, 0, pg_temp.legacy_orders(p_event);
  loop
    v_page := v_page + 1;
    v_n := 0;
    for r in select order_row from public.biz_event_orders_page(p_event, p_page_size, v_ts, v_id) loop
      v_n := v_n + 1;
      insert into t4943_out values (p_who, 'rpc', v_page, v_n, r.order_row);
      v_ts := (r.order_row ->> 'created_at')::timestamptz;
      v_id := (r.order_row ->> 'id')::uuid;
    end loop;
    exit when v_n < p_page_size or v_page > 50;
  end loop;
  reset role;
end;
$fn$;

select pg_temp.run_as('owner',      '49430000-0000-4000-8000-000000000001', '49430000-0000-4000-8200-000000000001', 2);
select pg_temp.run_as('finance',    '49430000-0000-4000-8000-000000000002', '49430000-0000-4000-8200-000000000001', 2);
select pg_temp.run_as('eventmgr',   '49430000-0000-4000-8000-000000000003', '49430000-0000-4000-8200-000000000001', 3);
select pg_temp.run_as('scanner',    '49430000-0000-4000-8000-000000000004', '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('venuestaff', '49430000-0000-4000-8000-000000000005', '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('otherowner', '49430000-0000-4000-8000-000000000006', '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('stranger',   '49430000-0000-4000-8000-000000000007', '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('buyer',      '49430000-0000-4000-8000-000000000008', '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('nouser',     null,                                   '49430000-0000-4000-8200-000000000001', 200);
select pg_temp.run_as('owner-deleted-event', '49430000-0000-4000-8000-000000000001', '49430000-0000-4000-8200-000000000002', 200);
select pg_temp.run_as('owner-other-brand',   '49430000-0000-4000-8000-000000000001', '49430000-0000-4000-8200-000000000003', 200);

do $test$
declare
  v_who text;
  v_legacy jsonb;
  v_rpc jsonb;
  v_o jsonb;
  v_n int;
begin
  -- PARITY: members who can read orders get exactly the old read, all pages joined.
  foreach v_who in array array['owner', 'finance', 'eventmgr', 'scanner'] loop
    select row_json into v_legacy from t4943_out where who = v_who and kind = 'legacy';
    select coalesce(jsonb_agg(row_json order by page, pos), '[]'::jsonb) into v_rpc
      from t4943_out where who = v_who and kind = 'rpc';
    if jsonb_array_length(v_legacy) <> 10 then
      raise exception 'PARITY %: fixture expects 10 legacy rows, got %', v_who, jsonb_array_length(v_legacy);
    end if;
    if v_rpc is distinct from v_legacy then
      raise exception 'PARITY %: RPC pages differ from the row-security read. legacy=% rpc=%', v_who, v_legacy, v_rpc;
    end if;
  end loop;

  -- SHAPE (owner): o1 has its refund + line, link label, two tickets, dates on the first, lead name.
  select row_json into v_o from t4943_out
   where who = 'owner' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000001';
  if jsonb_array_length(v_o -> 'refunds') <> 1
     or jsonb_array_length(v_o -> 'refunds' -> 0 -> 'refund_line_items') <> 1
     or (v_o -> 'refunds' -> 0 -> 'refund_line_items' -> 0 ->> 'amount_cents')::int <> 500 then
    raise exception 'SHAPE owner: o1 refunds wrong: %', v_o -> 'refunds';
  end if;
  if v_o -> 'ticket_type_links' ->> 'label' is distinct from 'Friends list' then
    raise exception 'SHAPE owner: link label missing: %', v_o -> 'ticket_type_links';
  end if;
  if jsonb_array_length(v_o -> 'tickets') <> 2
     or jsonb_array_length(v_o -> 'tickets' -> 0 -> 'ticket_event_dates') <> 2 then
    raise exception 'SHAPE owner: tickets / ticket dates wrong: %', v_o -> 'tickets';
  end if;
  if v_o ->> 'party_lead_name' is distinct from 'Ada Lead'
     or v_o -> 'events' ->> 'brand_id' is distinct from '49430000-0000-4000-8100-000000000001' then
    raise exception 'SHAPE owner: party lead / events embed wrong: %', v_o;
  end if;
  if v_o -> 'order_line_items' -> 0 -> 'ticket_types' ->> 'name' is distinct from 'Standard' then
    raise exception 'SHAPE owner: line ticket type missing';
  end if;
  -- issue #3281: the payout anchor (event_date_id) is on the order; an order without one says null.
  if v_o ->> 'event_date_id' is distinct from '49430000-0000-4000-8400-000000000002' then
    raise exception 'SHAPE owner: o1 payout anchor missing: %', v_o -> 'event_date_id';
  end if;
  if not exists (
    select 1 from t4943_out
     where who = 'owner' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000003'
       and row_json ? 'event_date_id' and row_json -> 'event_date_id' = 'null'::jsonb
  ) then
    raise exception 'SHAPE owner: o3 should carry event_date_id null';
  end if;
  -- o8's ticket type is deleted: null for a non-admin, as the ticket_types policies say.
  select row_json into v_o from t4943_out
   where who = 'owner' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000008';
  if (v_o -> 'order_line_items' -> 0 -> 'ticket_types') <> 'null'::jsonb then
    raise exception 'SHAPE owner: deleted ticket type leaked: %', v_o -> 'order_line_items';
  end if;
  -- o10's meeting point; o2's two refunds.
  select row_json into v_o from t4943_out
   where who = 'owner' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000010';
  if v_o -> 'experience_meeting_points' ->> 'meeting_point' is distinct from 'North gate, under the clock'
     or (v_o -> 'experience_meeting_points' ->> 'revision')::int <> 2 then
    raise exception 'SHAPE owner: meeting point wrong: %', v_o -> 'experience_meeting_points';
  end if;
  select row_json into v_o from t4943_out
   where who = 'owner' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000002';
  if jsonb_array_length(v_o -> 'refunds') <> 2 then
    raise exception 'SHAPE owner: o2 should show 2 refunds: %', v_o -> 'refunds';
  end if;

  -- SHAPE (event manager): o1 with NO refunds; o2 with only the refund they initiated; link label shown.
  select row_json into v_o from t4943_out
   where who = 'eventmgr' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000001';
  if v_o is null or jsonb_array_length(v_o -> 'refunds') <> 0 then
    raise exception 'SHAPE eventmgr: o1 refunds leaked to a non-payments role: %', v_o -> 'refunds';
  end if;
  if v_o -> 'ticket_type_links' ->> 'label' is distinct from 'Friends list' then
    raise exception 'SHAPE eventmgr: event managers see link labels';
  end if;
  select row_json into v_o from t4943_out
   where who = 'eventmgr' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000002';
  if jsonb_array_length(v_o -> 'refunds') <> 1
     or v_o -> 'refunds' -> 0 ->> 'id' <> '49430000-0000-4000-8a00-000000000003'
     or jsonb_array_length(v_o -> 'refunds' -> 0 -> 'refund_line_items') <> 1 then
    raise exception 'SHAPE eventmgr: o2 should show only the refund they initiated: %', v_o -> 'refunds';
  end if;

  -- SHAPE (scanner): sees the orders, no refunds anywhere, no link label.
  if exists (select 1 from t4943_out where who = 'scanner' and kind = 'rpc'
              and jsonb_array_length(row_json -> 'refunds') > 0) then
    raise exception 'SHAPE scanner: refunds leaked to a scanner';
  end if;
  if exists (select 1 from t4943_out where who = 'scanner' and kind = 'rpc'
              and (row_json -> 'ticket_type_links') <> 'null'::jsonb) then
    raise exception 'SHAPE scanner: link label leaked below event_manager';
  end if;
  if (select count(*) from t4943_out where who = 'scanner' and kind = 'rpc') <> 10 then
    raise exception 'SHAPE scanner: scanners read every order of the event';
  end if;

  -- SHAPE (finance): payment managers see every refund.
  select row_json into v_o from t4943_out
   where who = 'finance' and kind = 'rpc' and row_json ->> 'id' = '49430000-0000-4000-8700-000000000002';
  if jsonb_array_length(v_o -> 'refunds') <> 2 then
    raise exception 'SHAPE finance: o2 should show 2 refunds';
  end if;

  -- ISOLATION: zero rows for everyone who cannot read the event as a team member.
  foreach v_who in array array['venuestaff', 'otherowner', 'stranger', 'buyer', 'nouser',
                               'owner-deleted-event', 'owner-other-brand'] loop
    if exists (select 1 from t4943_out where who = v_who and kind = 'rpc') then
      raise exception 'ISOLATION %: got order rows', v_who;
    end if;
  end loop;
  -- The old read showed the non-member buyer their own order; the team list shows them nothing.
  select jsonb_array_length(row_json) into v_n from t4943_out where who = 'buyer' and kind = 'legacy';
  if v_n <> 1 then raise exception 'FIXTURE: the buyer should see 1 order under row security, saw %', v_n; end if;
  select jsonb_array_length(row_json) into v_n from t4943_out where who = 'otherowner' and kind = 'legacy';
  if v_n <> 0 then raise exception 'FIXTURE: the other brand owner should see 0 orders under row security, saw %', v_n; end if;

  -- PAGING (owner, page size 2): 5 full pages + 1 empty, no duplicates, strict keyset order.
  if (select count(distinct page) from t4943_out where who = 'owner' and kind = 'rpc') <> 5 then
    raise exception 'PAGING: expected 5 pages of 2';
  end if;
  if (select count(*) from t4943_out where who = 'owner' and kind = 'rpc')
     <> (select count(distinct row_json ->> 'id') from t4943_out where who = 'owner' and kind = 'rpc') then
    raise exception 'PAGING: a row came back twice';
  end if;
  if exists (
    select 1 from (
      select (row_json ->> 'created_at')::timestamptz ts, (row_json ->> 'id')::uuid id,
             lag((row_json ->> 'created_at')::timestamptz) over w pts, lag((row_json ->> 'id')::uuid) over w pid
      from t4943_out where who = 'owner' and kind = 'rpc'
      window w as (order by page, pos)
    ) s where pts is not null and not ((ts, id) < (pts, pid))
  ) then
    raise exception 'PAGING: rows are not strictly (created_at DESC, id DESC)';
  end if;
end;
$test$;

-- PAGING edge cases, run as the owner.
create function pg_temp.edge_cases() returns void
language plpgsql as $fn$
declare
  v_n int;
  v_state text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '49430000-0000-4000-8000-000000000001', true);
  perform set_config('request.jwt.claims', '{"sub":"49430000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  select count(*) into v_n from public.biz_event_orders_page('49430000-0000-4000-8200-000000000001', 0);
  if v_n <> 1 then raise exception 'PAGING: p_limit 0 should clamp to 1, got %', v_n; end if;
  select count(*) into v_n from public.biz_event_orders_page('49430000-0000-4000-8200-000000000001', null);
  if v_n <> 10 then raise exception 'PAGING: p_limit NULL should use the default page, got %', v_n; end if;
  select count(*) into v_n from public.biz_event_orders_page('49430000-0000-4000-8200-000000000001', 100000);
  if v_n <> 10 then raise exception 'PAGING: a huge p_limit should clamp (still 10 here), got %', v_n; end if;
  begin
    perform public.biz_event_orders_page('49430000-0000-4000-8200-000000000001', 2, now(), null);
    v_state := 'none';
  exception when others then
    v_state := sqlstate;
  end;
  if v_state <> '22023' then raise exception 'PAGING: a half cursor should raise 22023, got %', v_state; end if;
  -- Ties: the five 12:00 orders split across pages of 2 come back exactly once each.
  select count(*) into v_n from public.biz_event_orders_page(
    '49430000-0000-4000-8200-000000000001', 200,
    '2026-12-01 12:00:00+00', '49430000-0000-4000-8700-000000000005');
  -- Strictly after (12:00, o5) in DESC order: o4, o3 (same time, smaller id), then o2, o1.
  if v_n <> 4 then raise exception 'PAGING: tie cursor should leave 4 rows, got %', v_n; end if;
  reset role;
end;
$fn$;
select pg_temp.edge_cases();

do $test$
begin
  -- ANON: no EXECUTE (catalogue check; a denied call under `set role anon` crashes the local PG17
  -- image for any revoked function, as the #4888 suite notes).
  if has_function_privilege('anon', 'public.biz_event_orders_page(uuid, integer, timestamptz, uuid)', 'execute') then
    raise exception 'ANON: anon holds EXECUTE on biz_event_orders_page';
  end if;
  if has_function_privilege('public', 'public.biz_event_orders_page(uuid, integer, timestamptz, uuid)', 'execute') then
    raise exception 'ANON: PUBLIC holds EXECUTE on biz_event_orders_page';
  end if;
  if not has_function_privilege('authenticated', 'public.biz_event_orders_page(uuid, integer, timestamptz, uuid)', 'execute') then
    raise exception 'SHAPE: authenticated lacks EXECUTE';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.biz_event_orders_page(uuid, integer, timestamptz, uuid)'::regprocedure
      and p.prosecdef and p.provolatile = 's'
      and p.proconfig @> array['search_path=public, pg_temp']
  ) then
    raise exception 'SHAPE: not SECURITY DEFINER / STABLE / pinned search_path';
  end if;
  raise notice '#4943 biz_event_orders_page: PARITY, SHAPE, ISOLATION, PAGING, ANON all pass';
end;
$test$;

rollback;
