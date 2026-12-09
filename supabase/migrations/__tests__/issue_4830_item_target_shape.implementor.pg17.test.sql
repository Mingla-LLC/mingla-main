-- Issue #4830 slice 1 (Bug A): a sale price saved from the Host app (which
-- sends listingKind on an item target) stores listing_kind NULL instead of
-- tripping bdt_shape. A listing_kind target still keeps its listing_kind, and
-- a listing_kind target that carries a targetId is still refused.
-- MINGLA-INVARIANT: I-4830-ITEM-TARGET-NO-LISTING-KIND | issue #4830 | issue_3872_upsert_discount stores listing_kind only on a listing_kind target; an item target (ticket_type, menu_item, venue_deposit) is saved with listing_kind NULL whatever the client sends.
-- FAILS-ON-REVERT: put back NULLIF(v_t->>'listingKind','') in the target
-- INSERT of 20290110004830 -> the ticket_type create raises bdt_shape.
\set ON_ERROR_STOP on
begin;

set local session_replication_role = replica;
insert into auth.users (id,email) values
  ('48300000-0000-4000-8000-000000000001','issue4830-s1-host@mingla.test');
insert into public.creator_accounts (id) values ('48300000-0000-4000-8000-000000000001');
insert into public.brands (id,account_id,name,slug,default_currency,pricing_currency,payment_provider,payment_country)
values ('48300000-0000-4000-8100-000000000001','48300000-0000-4000-8000-000000000001',
        'Issue 4830 S1 brand','issue-4830-s1-brand','GBP','GBP','stripe','GB');
insert into public.events (id,brand_id,title,slug,status)
values ('48300000-0000-4000-8200-000000000001','48300000-0000-4000-8100-000000000001','S1 Night','issue-4830-s1-night','scheduled');
insert into public.ticket_types (id,event_id,name,price_cents,is_free,currency)
values ('48300000-0000-4000-8300-000000000001','48300000-0000-4000-8200-000000000001','Night Pass',2500,false,'GBP'),
       ('48300000-0000-4000-8300-000000000002','48300000-0000-4000-8200-000000000001','Early Pass',2500,false,'GBP');
insert into public.menus (id,brand_id,name)
values ('48300000-0000-4000-8400-000000000001','48300000-0000-4000-8100-000000000001','S1 Menu');
insert into public.menu_items (id,menu_id,brand_id,name,currency,price_cents)
values ('48300000-0000-4000-8500-000000000001','48300000-0000-4000-8400-000000000001',
        '48300000-0000-4000-8100-000000000001','Jollof','GBP',1500);
insert into public.venue_listings (id,brand_id,slug,name,lat,lng,venue_category)
values ('48300000-0000-4000-8600-000000000001','48300000-0000-4000-8100-000000000001',
        'issue4830s1venue','S1 Venue',51.5,-0.1,'restaurant');
insert into public.venue_reservation_settings (brand_id,venue_id,fee_amount_cents)
values ('48300000-0000-4000-8100-000000000001','48300000-0000-4000-8600-000000000001',2000);
set local session_replication_role = origin;

do $test$
declare
  v_actor constant uuid := '48300000-0000-4000-8000-000000000001';
  v_brand constant uuid := '48300000-0000-4000-8100-000000000001';
  v_case record;
  v_row jsonb;
  v_refused boolean;
begin
  -- Happy path: the exact Host payload (targetKind + targetId + listingKind).
  for v_case in select * from (values
    ('ticket_type','48300000-0000-4000-8300-000000000001'::uuid,'event',2000),
    ('menu_item','48300000-0000-4000-8500-000000000001'::uuid,'venue',1000),
    ('venue_deposit','48300000-0000-4000-8600-000000000001'::uuid,'venue',1500)
  ) c(kind,id,listing_kind,price) loop
    v_row := public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','sale_price','name','S1 sale '||v_case.kind,
      'valueType','set_price','valueMinor',v_case.price,'scopeKind','items',
      'combinesWith','any','status','active','source','host',
      'targets',jsonb_build_array(jsonb_build_object(
        'targetKind',v_case.kind,'targetId',v_case.id,'listingKind',v_case.listing_kind))));
    if (v_row->>'kind') <> 'sale_price' then
      raise exception 'S1 % did not save a sale_price', v_case.kind;
    end if;
    if not exists (select 1 from public.brand_discount_targets
                    where discount_id=(v_row->>'id')::uuid and target_kind=v_case.kind
                      and target_id=v_case.id and listing_kind is null) then
      raise exception 'S1 % target kept listing_kind', v_case.kind;
    end if;
  end loop;

  -- SC-1.5: a listing_kind target still stores listing_kind.
  v_row := public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
    'brandId',v_brand,'kind','automatic','name','S1 all events','valueType','percent',
    'valueBps',1000,'scopeKind','listing_kinds','combinesWith','any',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','listing_kind','listingKind','event'))));
  if not exists (select 1 from public.brand_discount_targets
                  where discount_id=(v_row->>'id')::uuid and target_kind='listing_kind'
                    and listing_kind='event' and target_id is null) then
    raise exception 'S1 listing_kind target lost its listing_kind';
  end if;

  -- Adversarial: a listing_kind target that carries a targetId is still refused.
  v_refused := false;
  begin
    perform public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','automatic','name','S1 bad shape','valueType','percent',
      'valueBps',1000,'scopeKind','listing_kinds','combinesWith','any',
      'targets',jsonb_build_array(jsonb_build_object('targetKind','listing_kind',
        'listingKind','event','targetId','48300000-0000-4000-8200-000000000001'))));
  exception when check_violation then
    v_refused := sqlerrm like '%bdt_shape%';
  end;
  if not v_refused then
    raise exception 'S1 listing_kind target with a targetId was not refused by bdt_shape';
  end if;

  -- A sale price at or above list is still refused (set_price_not_lower).
  v_refused := false;
  begin
    perform public.issue_3872_upsert_discount(v_actor,'create',jsonb_build_object(
      'brandId',v_brand,'kind','sale_price','name','S1 too high','valueType','set_price',
      'valueMinor',2500,'scopeKind','items','combinesWith','any',
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type',
        'targetId','48300000-0000-4000-8300-000000000002','listingKind','event'))));
  exception when others then
    v_refused := sqlerrm = 'set_price_not_lower';
  end;
  if not v_refused then raise exception 'S1 set_price_not_lower no longer raised'; end if;
end;
$test$;

rollback;
