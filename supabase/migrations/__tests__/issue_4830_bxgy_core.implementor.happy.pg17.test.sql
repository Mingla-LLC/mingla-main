-- Issue #4830 slice 2 (part 1): the Buy X, get Y free core.
--   * the writer saves an offer with the spec defaults; refusals:
--     offer_needs_paid_ticket, offer_overlap, bd_bxgy_shape;
--   * issue_4830_free_units: earned (repeats), add-more hint, flag off,
--     per-buyer cap (never blocks), offer total cap, capacity mode C with
--     allow_paid and block, mode U;
--   * ol_free_shape, issue_4830_free_line_guard, the outside-capacity guard,
--     and the counters ignoring outside-capacity tickets;
--   * the quote digest covers the free count (a tampered freeQty changes it)
--     and is unchanged when no offer is in the cart.
-- MINGLA-INVARIANT: I-4830-BXGY-SHAPE | issue #4830 | A buy_x_get_y discount is free_units on one item scope with buy/get and every offer setting set, and no value, currency, code, schedule or ticket count; every other kind has every offer column NULL.
-- MINGLA-INVARIANT: I-FREE-LINE-ZERO-LINKED | issue #4830 | A free order line costs 0 (unit, total, discount and list prices) and is linked to a paid line of the same ticket type on the same order (ol_free_shape + issue_4830_free_line_guard).
-- MINGLA-INVARIANT: I-OUTSIDE-CAPACITY-ONLY-FREE | issue #4830 | tickets.outside_capacity is true only on a ticket of a free line (free_with_line_item_id set); issue_4830_outside_capacity_guard refuses anything else.
-- MINGLA-INVARIANT: I-PAID-NEVER-EXCEEDS-CAPACITY | issue #4830 | Counted tickets (NOT outside_capacity) per ticket type never exceed quantity_total: issue_2491_derived_sold/held and the per-date and public counters ignore outside-capacity rows, so free tickets in mode U never take a paid seat.
-- FAILS-ON-REVERT: drop `AND NOT t.outside_capacity` from issue_2491_derived_sold
-- -> "derived_sold ignores outside-capacity tickets" fails; drop the per-buyer
-- block in issue_4830_free_units -> "buyer cap" fails.
\set ON_ERROR_STOP on
begin;

set local session_replication_role = replica;
insert into auth.users (id,email) values
  ('48302000-0000-4000-8000-000000000001','issue4830-s2-host@mingla.test');
insert into public.creator_accounts (id) values ('48302000-0000-4000-8000-000000000001');
insert into public.brands (id,account_id,name,slug,default_currency,pricing_currency,payment_provider,payment_country)
values ('48302000-0000-4000-8100-000000000001','48302000-0000-4000-8000-000000000001',
        'Harmattan Club test','issue-4830-s2-brand','GBP','GBP','stripe','GB');
insert into public.events (id,brand_id,title,slug,status,published_at,visibility)
values ('48302000-0000-4000-8200-000000000001','48302000-0000-4000-8100-000000000001','S2 Night','issue-4830-s2-night','scheduled',now(),'public');
insert into public.ticket_types (id,event_id,name,price_cents,is_free,currency,quantity_total,is_unlimited) values
  ('48302000-0000-4000-8300-000000000001','48302000-0000-4000-8200-000000000001','Standard',500,false,'GBP',10,false),
  ('48302000-0000-4000-8300-000000000002','48302000-0000-4000-8200-000000000001','Free RSVP',0,true,null,100,false);
update public.feature_flags set is_enabled=true where flag_key in ('discounts_enabled','buy_x_get_y_enabled');
set local session_replication_role = origin;

create temp table t_ids(k text primary key, v uuid) on commit drop;

do $test$
declare
  v_actor constant uuid := '48302000-0000-4000-8000-000000000001';
  v_brand constant uuid := '48302000-0000-4000-8100-000000000001';
  v_tt constant uuid := '48302000-0000-4000-8300-000000000001';
  v_buyer constant jsonb := '{"email":"buyer@mingla.test"}';
  v_offer jsonb;
  v_f jsonb;
  v_refused text;
begin
  v_offer := public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
    'buyQty',2,'getQty',1,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_tt,'listingKind','event'))));
  insert into t_ids values ('offer',(v_offer->>'id')::uuid);
  if v_offer->>'value_type'<>'free_units' or (v_offer->>'combine_with_sale_price')::boolean is not true
     or (v_offer->>'combine_with_codes')::boolean or (v_offer->>'combine_with_automatic')::boolean
     or (v_offer->>'free_counts_toward_capacity')::boolean is not true
     or v_offer->>'near_full_behaviour'<>'allow_paid' or v_offer->>'currency' is not null then
    raise exception 'offer defaults wrong: %', v_offer;
  end if;

  -- earned repeats; the hint comes from the server.
  v_f := public.issue_4830_free_units(v_tt,2,v_buyer,now(),false);
  if (v_f->>'freeQty')::int<>1 or (v_f->>'discountId')::uuid<>(v_offer->>'id')::uuid then raise exception '2 paid: %',v_f; end if;
  v_f := public.issue_4830_free_units(v_tt,3,v_buyer,now(),false);
  if (v_f->>'freeQty')::int<>1 or (v_f->>'addForNext')::int<>1 or (v_f->>'nextFreeQty')::int<>1 then raise exception '3 paid: %',v_f; end if;
  v_f := public.issue_4830_free_units(v_tt,4,v_buyer,now(),false);
  if (v_f->>'freeQty')::int<>2 then raise exception '4 paid: %',v_f; end if;
  v_f := public.issue_4830_free_units(v_tt,1,v_buyer,now(),false);
  if (v_f->>'freeQty')::int<>0 or v_f->>'reason'<>'not_enough_paid'
     or (v_f->>'addForNext')::int<>1 or (v_f->>'nextFreeQty')::int<>1 then raise exception '1 paid: %',v_f; end if;

  -- After the offer's end: 0 free, reason ended.
  v_f := public.issue_4830_free_units(v_tt,2,v_buyer,now()-interval '1 day',false);
  if (v_f->>'freeQty')::int<>0 then raise exception 'before start: %',v_f; end if;

  -- Flag off: identical to no offer.
  update public.feature_flags set is_enabled=false where flag_key='buy_x_get_y_enabled';
  v_f := public.issue_4830_free_units(v_tt,2,v_buyer,now(),false);
  if (v_f->>'freeQty')::int<>0 or v_f->>'discountId' is not null then raise exception 'flag off: %',v_f; end if;
  update public.feature_flags set is_enabled=true where flag_key='buy_x_get_y_enabled';

  -- Writer refusals.
  v_refused := null;
  begin
    perform public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','On a free ticket','scopeKind','items','buyQty',2,'getQty',1,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48302000-0000-4000-8300-000000000002'))));
  exception when others then v_refused := sqlerrm; end;
  if v_refused is distinct from 'offer_needs_paid_ticket' then raise exception 'free ticket offer: %',v_refused; end if;
  v_refused := null;
  begin
    perform public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','Overlap','scopeKind','items','buyQty',3,'getQty',1,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_tt))));
  exception when others then v_refused := sqlerrm; end;
  if v_refused is distinct from 'offer_overlap' then raise exception 'overlap: %',v_refused; end if;
  v_refused := null;
  begin
    perform public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','Zero buy','scopeKind','items','buyQty',0,'getQty',1,
      'startsAt','2031-01-01T00:00:00Z',
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_tt))));
  exception when check_violation then v_refused := 'check'; end;
  if v_refused is distinct from 'check' then raise exception 'buy 0 not refused'; end if;
  v_refused := null;
  begin
    insert into public.brand_discounts(brand_id,kind,code,name,value_type,value_bps,scope_kind,combines_with,buy_qty,created_by)
    values (v_brand,'code','BXGYCODE','code with buy','percent',1000,'brand','automatic_only',2,v_actor);
  exception when check_violation then v_refused := sqlerrm; end;
  if v_refused not like '%bd_bxgy_shape%' then raise exception 'code with buy_qty: %',v_refused; end if;
end;
$test$;

-- Orders, lines and tickets for the caps and guards.
set local session_replication_role = replica;
insert into public.orders (id,event_id,buyer_email,buyer_phone_e164,payment_status,total_cents,currency) values
  ('48302000-0000-4000-8700-000000000001','48302000-0000-4000-8200-000000000001','buyer@mingla.test','+447700900830','paid',1000,'GBP');
insert into public.order_line_items (id,order_id,ticket_type_id,quantity,unit_price_cents,total_cents,list_unit_price_cents,discount_cents) values
  ('48302000-0000-4000-8800-000000000001','48302000-0000-4000-8700-000000000001','48302000-0000-4000-8300-000000000001',2,500,1000,500,0);
set local session_replication_role = origin;

do $test$
declare
  v_tt constant uuid := '48302000-0000-4000-8300-000000000001';
  v_order constant uuid := '48302000-0000-4000-8700-000000000001';
  v_paid_line constant uuid := '48302000-0000-4000-8800-000000000001';
  v_offer uuid := (select v from t_ids where k='offer');
  v_f jsonb;
  v_refused text;
  i int;
begin
  -- I-FREE-LINE-ZERO-LINKED: a priced free line is refused; a linked £0 line saves.
  v_refused := null;
  begin
    insert into public.order_line_items (order_id,ticket_type_id,quantity,unit_price_cents,total_cents,discount_cents,free_with_line_item_id,offer_discount_id)
    values (v_order,v_tt,1,500,500,0,v_paid_line,v_offer);
  exception when check_violation then v_refused := sqlerrm; end;
  if v_refused not like '%ol_free_shape%' then raise exception 'priced free line: %',v_refused; end if;
  v_refused := null;
  begin
    insert into public.order_line_items (order_id,ticket_type_id,quantity,unit_price_cents,total_cents,discount_cents,free_with_line_item_id,offer_discount_id)
    values (v_order,'48302000-0000-4000-8300-000000000002',1,0,0,0,v_paid_line,v_offer);
  exception when others then v_refused := sqlerrm; end;
  if v_refused is distinct from 'free_line_parent_invalid' then raise exception 'cross-ticket free line: %',v_refused; end if;
  insert into public.order_line_items (id,order_id,ticket_type_id,quantity,unit_price_cents,total_cents,discount_cents,list_unit_price_cents,free_with_line_item_id,offer_discount_id)
  values ('48302000-0000-4000-8800-000000000002',v_order,v_tt,1,0,0,0,0,v_paid_line,v_offer);

  -- I-OUTSIDE-CAPACITY-ONLY-FREE: refused on a paid line's ticket.
  v_refused := null;
  begin
    insert into public.tickets (order_id,ticket_type_id,event_id,qr_code,status,order_line_item_id,outside_capacity)
    values (v_order,v_tt,'48302000-0000-4000-8200-000000000001','qr-4830-x','valid',v_paid_line,true);
  exception when others then v_refused := sqlerrm; end;
  if v_refused is distinct from 'outside_capacity_needs_free_line' then raise exception 'outside on paid: %',v_refused; end if;

  -- 2 paid + 1 free (counted) tickets.
  insert into public.tickets (order_id,ticket_type_id,event_id,qr_code,status,order_line_item_id) values
    (v_order,v_tt,'48302000-0000-4000-8200-000000000001','qr-4830-p1','valid',v_paid_line),
    (v_order,v_tt,'48302000-0000-4000-8200-000000000001','qr-4830-p2','valid',v_paid_line),
    (v_order,v_tt,'48302000-0000-4000-8200-000000000001','qr-4830-f1','valid','48302000-0000-4000-8800-000000000002');
  if public.issue_2491_derived_sold(v_tt)<>3 then raise exception 'mode C sold should be 3'; end if;

  -- Per-buyer cap 1: the same buyer's next purchase gets 0, never blocked.
  update public.brand_discounts set max_free_per_buyer=1 where id=v_offer;
  v_f := public.issue_4830_free_units(v_tt,2,'{"email":"BUYER@mingla.test"}',now(),true);
  if (v_f->>'freeQty')::int<>0 or v_f->>'reason'<>'buyer_cap' or (v_f->>'blocked')::boolean then raise exception 'buyer cap: %',v_f; end if;
  v_f := public.issue_4830_free_units(v_tt,2,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>1 then raise exception 'other buyer: %',v_f; end if;
  update public.brand_discounts set max_free_per_buyer=null where id=v_offer;

  -- Offer total cap 1 (already issued 1): 0 free, reason offer_cap.
  update public.brand_discounts set free_total_cap=1 where id=v_offer;
  v_f := public.issue_4830_free_units(v_tt,2,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>0 or v_f->>'reason'<>'offer_cap' then raise exception 'offer cap: %',v_f; end if;
  update public.brand_discounts set free_total_cap=null where id=v_offer;

  -- Mode C near full: capacity 10, 3 sold; 7 left. 6 paid earns 3, room 1.
  v_f := public.issue_4830_free_units(v_tt,6,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>1 or v_f->>'reason'<>'capacity' or (v_f->>'blocked')::boolean then raise exception 'mode C allow_paid: %',v_f; end if;
  update public.brand_discounts set near_full_behaviour='block' where id=v_offer;
  v_f := public.issue_4830_free_units(v_tt,6,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>0 or not (v_f->>'blocked')::boolean then raise exception 'mode C block: %',v_f; end if;
  -- 2 paid still fits its free one: not blocked.
  v_f := public.issue_4830_free_units(v_tt,2,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>1 or (v_f->>'blocked')::boolean then raise exception 'mode C block fits: %',v_f; end if;

  -- Mode U: free tickets never compared with capacity.
  update public.brand_discounts set free_counts_toward_capacity=false where id=v_offer;
  v_f := public.issue_4830_free_units(v_tt,6,'{"email":"other@mingla.test"}',now(),false);
  if (v_f->>'freeQty')::int<>3 or not (v_f->>'outsideCapacity')::boolean then raise exception 'mode U: %',v_f; end if;

  -- derived_sold ignores outside-capacity tickets.
  update public.tickets set outside_capacity=true where qr_code='qr-4830-f1';
  if public.issue_2491_derived_sold(v_tt)<>2 then raise exception 'derived_sold ignores outside-capacity tickets failed'; end if;
  if (select sold_count from public.ticket_types where id=v_tt)<>2 then raise exception 'sold_count trigger did not recompute on outside_capacity'; end if;
  if (select remaining from public.pg_public_ticket_types_remaining('48302000-0000-4000-8200-000000000001') r where r.ticket_type_id=v_tt) is distinct from 8 then
    raise exception 'public remaining should count paid only';
  end if;

  -- The quote digest covers free counts; no offer = unchanged digest.
  if public.issue_4830_free_digest('abc',null)<>'abc' or public.issue_4830_free_digest('abc','{}')<>'abc' then
    raise exception 'digest changed without an offer';
  end if;
  if public.issue_4830_free_digest('abc',jsonb_build_object(v_tt::text,'{"discountId":"x","freeQty":1}'::jsonb))
     = public.issue_4830_free_digest('abc',jsonb_build_object(v_tt::text,'{"discountId":"x","freeQty":5}'::jsonb)) then
    raise exception 'tampered freeQty kept the digest';
  end if;
end;
$test$;

rollback;
