-- Issue #4830 pass 1c: the door prices like online, Tap to Pay checks the
-- offer before any charge, and the event tier read carries the offer.
--   P1 door quote (pay code / Tap to Pay): sale price + offer -> net unit 500,
--      list 1000, 1 free; subtotal (the fee base) is the net 1000.
--   P2 cash sale: order list 2000, discount 1000, net/total 1000; the line is
--      500 net with an order_discount_lines row; 2 paid + 1 free tickets.
--   P3 biz_door_sale_quote (the Host's cash total) equals what P2 charged.
--   P4 combine_with_sale_price off: the door charges list, no sale entry.
--   P5 Tap to Pay hold at intent: cap 1 -> first intent holds 1 free; the
--      online quote then sees 0 left; a second intent holds 0 (allow_paid).
--   P6 block at intent: offer_free_no_room before any charge; nothing held.
--   P7 record path (intent fixture): 2 paid + 1 free minted from the held
--      snapshot, list/discount/net from the intent, discount audit rows,
--      hold released.
--   P8 a true intent->capture race: counted mode, the room is sold between
--      intent and capture -> paid minted, free_shortfall = 1.
--   P9 pg_public_event_tier_pricing carries the offer (anon), NULL without.
-- MINGLA-INVARIANT: I-DOOR-PRICES-LIKE-ONLINE | issue #4830 | A door quote, door sale and Tap to Pay intent price each ticket through issue_3872_discount_candidates + issue_3872_discount_apply with the offer's combine switches, exactly as issue_3872_ticket_quote does; gate: issue_4830_door_pricing_tap.implementor.pg17.test.sql P1-P4.
-- MINGLA-INVARIANT: I-TAP-FREE-CHECKED-BEFORE-CHARGE | issue #4830 | A Tap to Pay intent's free tickets are computed under the offer lock and held before the PaymentIntent exists; block refuses offer_free_no_room with nothing charged; biz_door_tap_record records free_shortfall only for capacity or cap taken between intent and capture; gate: issue_4830_door_pricing_tap.implementor.pg17.test.sql P5-P8.
-- FAILS-ON-REVERT: issue_4271_door_quote_lines without issue_4830_door_price
-- -> P1; biz_door_sale_record at list -> P2; free_units without
-- issue_4830_door_tap_held -> P5; tier pricing without `offer` -> P9.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_owner constant uuid := '48304000-0000-4000-8000-000000000001';
  v_brand constant uuid := '48304000-0000-4000-8100-000000000001';
  v_event constant uuid := '48304000-0000-4000-8200-000000000001';
  v_date  constant uuid := '48304000-0000-4000-8250-000000000001';
  tS constant uuid := '48304000-0000-4000-8300-000000000001';
  tN constant uuid := '48304000-0000-4000-8300-000000000002';
  tK constant uuid := '48304000-0000-4000-8300-000000000003';
  tB constant uuid := '48304000-0000-4000-8300-000000000004';
  tR constant uuid := '48304000-0000-4000-8300-000000000005';
  tP constant uuid := '48304000-0000-4000-8300-000000000006';
  v_t uuid; v_q jsonb; v_o jsonb; v_order uuid; v_line uuid; v_err text;
  v_i1 uuid; v_i2 uuid; v_i3 uuid; v_r jsonb; v_offer_k uuid;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-s2c-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-s2c-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club test','issue-4830-s2c-brand','GBP','stripe','GB','GB','GBP',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_s2c',true,true,'GB','gbp');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES (v_event,v_brand,v_owner,'S2c Night','issue-4830-s2c-night','event','scheduled','public','UTC','GBP');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES (v_date,v_event,now()-interval '1 hour',now()+interval '3 hours','UTC',true);
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (tS,v_event,'Sale at the door',1000,'GBP',false,40,false,1,10,true,true),
         (tN,v_event,'Sale not combined',1000,'GBP',false,40,false,1,10,true,true),
         (tK,v_event,'Capped',1000,'GBP',false,40,false,1,10,true,true),
         (tB,v_event,'Capped block',1000,'GBP',false,40,false,1,10,true,true),
         (tR,v_event,'Race room',1000,'GBP',false,4,false,1,10,true,true),
         (tP,v_event,'Plain',1500,'GBP',false,40,false,1,10,true,true);
  FOR v_t IN SELECT unnest(ARRAY[tS,tN,tK,tB,tR]) LOOP
    v_r := public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
      'buyQty',2,'getQty',1,
      'combineWithSalePrice',v_t<>tN,
      'freeTotalCap',CASE WHEN v_t IN (tK,tB) THEN 1 END,
      'nearFullBehaviour',CASE WHEN v_t=tB THEN 'block' ELSE 'allow_paid' END,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_t))));
  END LOOP;
  SELECT d.id INTO v_offer_k FROM public.brand_discounts d JOIN public.brand_discount_targets t ON t.discount_id=d.id
   WHERE t.target_id=tK AND d.kind='buy_x_get_y';
  FOR v_t IN SELECT unnest(ARRAY[tS,tN]) LOOP
    PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',v_brand,'kind','sale_price','name','Early price','valueType','set_price','valueMinor',500,'scopeKind','items',
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_t))));
  END LOOP;

  -- ---------- P1: door quote prices through the engine ----------
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tS,'quantity',2)));
  IF (v_q->>'subtotalCents')::int<>1000 OR (v_q->>'listSubtotalCents')::int<>2000 OR (v_q->>'discountCents')::int<>1000
     OR (v_q#>>'{lines,0,unitCents}')::int<>500 OR (v_q#>>'{lines,0,listUnitCents}')::int<>1000
     OR (v_q#>>'{lines,0,freeQuantity}')::int<>1 OR (v_q#>>'{lines,0,discounts,0,kind}')<>'sale_price' THEN
    RAISE EXCEPTION 'P1 door quote: %',v_q;
  END IF;

  -- ---------- P2: cash sale charges the same ----------
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  v_o := public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tS,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48304000-0000-4000-8500-000000000001');
  v_order := (v_o->>'orderId')::uuid;
  SELECT id INTO v_line FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NULL;
  IF jsonb_array_length(v_o->'ticketIds')<>3
     OR (SELECT total_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT list_subtotal_cents FROM public.orders WHERE id=v_order)<>2000
     OR (SELECT discount_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT net_subtotal_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT buyer_total_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT unit_price_cents FROM public.order_line_items WHERE id=v_line)<>500
     OR (SELECT list_unit_price_cents FROM public.order_line_items WHERE id=v_line)<>1000
     OR (SELECT total_cents FROM public.order_line_items WHERE id=v_line)<>1000
     OR (SELECT amount_minor FROM public.order_discount_lines WHERE order_id=v_order AND line_ref=v_line::text)<>1000
     OR (SELECT amount_cents FROM public.door_sales_ledger WHERE order_id=v_order)<>1000 THEN
    RAISE EXCEPTION 'P2 cash sale: %',v_o;
  END IF;

  -- ---------- P3: the Host's cash total from the server ----------
  v_q := public.biz_door_sale_quote(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tS,'quantity',2)));
  IF (v_q->>'totalCents')::int<>1000 OR (v_q#>>'{lines,0,freeQuantity}')::int<>1
     OR (v_q#>>'{lines,0,unitCents}')::int<>500 THEN
    RAISE EXCEPTION 'P3 cash quote: %',v_q;
  END IF;

  -- ---------- P4: sale price not combined with the offer ----------
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tN,'quantity',2)));
  IF (v_q->>'subtotalCents')::int<>2000 OR jsonb_array_length(v_q#>'{lines,0,discounts}')<>0
     OR (v_q#>>'{lines,0,freeQuantity}')::int<>1 THEN
    RAISE EXCEPTION 'P4 sale not combined: %',v_q;
  END IF;

  -- ---------- P5: Tap to Pay holds the free ticket at intent ----------
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tK,'quantity',2)));
  INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by)
  VALUES (v_brand,v_event,v_date,gen_random_uuid(),v_q->'lines','GBP',2000,90,2090,90,'acct_issue_4830_s2c',v_owner)
  RETURNING id INTO v_i1;
  v_r := public.issue_4830_door_tap_hold(v_i1);
  IF (v_r#>>'{lines,0,freeQuantity}')::int<>1 OR NOT (v_r->>'held')::boolean
     OR (SELECT free_held_at FROM public.door_tap_intents WHERE id=v_i1) IS NULL
     OR public.issue_4830_door_tap_held(v_offer_k)<>1 THEN
    RAISE EXCEPTION 'P5 first hold: %',v_r;
  END IF;
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tK,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto',NULL,'s2c-online@mingla.test',NULL,NULL,NULL,false);
  IF (v_q#>>'{lines,0,free,quantity}')::int<>0 OR v_q#>>'{lines,0,free,reason}'<>'offer_cap' THEN
    RAISE EXCEPTION 'P5 online quote must see the held free ticket: %',v_q;
  END IF;
  INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by)
  VALUES (v_brand,v_event,v_date,gen_random_uuid(),v_q->'lines','GBP',2000,90,2090,90,'acct_issue_4830_s2c',v_owner)
  RETURNING id INTO v_i2;
  UPDATE public.door_tap_intents SET lines=jsonb_build_array(jsonb_build_object('ticketTypeId',tK,'name','Capped','quantity',2,'unitCents',1000,'freeQuantity',1))
   WHERE id=v_i2;
  v_r := public.issue_4830_door_tap_hold(v_i2);
  IF (v_r#>>'{lines,0,freeQuantity}')::int<>0 OR (v_r->>'held')::boolean THEN
    RAISE EXCEPTION 'P5 second hold must be 0 (client count ignored): %',v_r;
  END IF;

  -- ---------- P6: block refuses at intent, before any charge ----------
  INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by)
  VALUES (v_brand,v_event,v_date,gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('ticketTypeId',tB,'name','Capped block','quantity',2,'unitCents',1000)),
    'GBP',2000,90,2090,90,'acct_issue_4830_s2c',v_owner) RETURNING id INTO v_i3;
  UPDATE public.brand_discounts d SET free_total_cap=1 FROM public.brand_discount_targets t
   WHERE t.discount_id=d.id AND t.target_id=tB;
  -- fill the block offer's cap with a cash sale first
  PERFORM public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tB,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48304000-0000-4000-8500-000000000002');
  v_err := NULL;
  BEGIN
    PERFORM public.issue_4830_door_tap_hold(v_i3);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_free_no_room'
     OR (SELECT free_held_at FROM public.door_tap_intents WHERE id=v_i3) IS NOT NULL
     OR (SELECT stripe_payment_intent_id FROM public.door_tap_intents WHERE id=v_i3) IS NOT NULL THEN
    RAISE EXCEPTION 'P6 block at intent: %',v_err;
  END IF;

  -- ---------- P7: record path from the held intent ----------
  UPDATE public.door_tap_intents SET stripe_payment_intent_id='pi_issue4830s2cP7' WHERE id=v_i1;
  v_o := public.biz_door_tap_record('pi_issue4830s2cP7','ch_issue4830s2cP7',2090,'visa','4242');
  v_order := (v_o->>'orderId')::uuid;
  IF jsonb_array_length(v_o->'ticketIds')<>3
     OR (SELECT count(*) FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NOT NULL AND quantity=1)<>1
     OR (SELECT free_shortfall FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NULL)<>0
     OR (SELECT list_subtotal_cents FROM public.orders WHERE id=v_order)<>2000
     OR (SELECT net_subtotal_cents FROM public.orders WHERE id=v_order)<>2000
     OR (SELECT status FROM public.door_tap_intents WHERE id=v_i1)<>'recorded'
     OR public.issue_4830_door_tap_held(v_offer_k)<>0
     OR public.issue_4830_offer_free_used(v_offer_k)<>1 THEN
    RAISE EXCEPTION 'P7 record: %',v_o;
  END IF;
  -- a sale-priced intent records its list, discount and audit rows
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tS,'quantity',2)));
  INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by,stripe_payment_intent_id)
  VALUES (v_brand,v_event,v_date,gen_random_uuid(),v_q->'lines','GBP',1000,45,1045,45,'acct_issue_4830_s2c',v_owner,'pi_issue4830s2cP7b')
  RETURNING id INTO v_i2;
  v_o := public.biz_door_tap_record('pi_issue4830s2cP7b','ch_issue4830s2cP7b',1045,'visa','4242');
  v_order := (v_o->>'orderId')::uuid;
  IF (SELECT list_subtotal_cents FROM public.orders WHERE id=v_order)<>2000
     OR (SELECT discount_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT net_subtotal_cents FROM public.orders WHERE id=v_order)<>1000
     OR (SELECT unit_price_cents FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NULL)<>500
     OR (SELECT count(*) FROM public.order_discount_lines WHERE order_id=v_order)<>1 THEN
    RAISE EXCEPTION 'P7 sale-priced record: %',v_o;
  END IF;

  -- ---------- P8: a true intent->capture race (counted mode) ----------
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tR,'quantity',2)));
  INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
    subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by)
  VALUES (v_brand,v_event,v_date,gen_random_uuid(),v_q->'lines','GBP',2000,90,2090,90,'acct_issue_4830_s2c',v_owner)
  RETURNING id INTO v_i3;
  v_r := public.issue_4830_door_tap_hold(v_i3);
  IF (v_r#>>'{lines,0,freeQuantity}')::int<>1 THEN RAISE EXCEPTION 'P8 hold: %',v_r; END IF;
  -- between intent and capture another door sale takes the room
  PERFORM public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tR,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48304000-0000-4000-8500-000000000003');
  UPDATE public.door_tap_intents SET stripe_payment_intent_id='pi_issue4830s2cP8' WHERE id=v_i3;
  v_o := public.biz_door_tap_record('pi_issue4830s2cP8','ch_issue4830s2cP8',2090,'visa','4242');
  v_order := (v_o->>'orderId')::uuid;
  IF jsonb_array_length(v_o->'ticketIds')<>2
     OR (SELECT free_shortfall FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NULL)<>1 THEN
    RAISE EXCEPTION 'P8 race shortfall: %',v_o;
  END IF;

  -- ---------- P9: the event tier read carries the offer ----------
  SET LOCAL ROLE anon;
  IF (SELECT (offer->>'buy')::int FROM public.pg_public_event_tier_pricing(v_event) WHERE ticket_type_id=tS)<>2
     OR (SELECT (offer->>'freeLeft')::int FROM public.pg_public_event_tier_pricing(v_event) WHERE ticket_type_id=tK)<>0
     OR (SELECT offer FROM public.pg_public_event_tier_pricing(v_event) WHERE ticket_type_id=tP) IS NOT NULL
     OR (SELECT sale_base_cents FROM public.pg_public_event_tier_pricing(v_event) WHERE ticket_type_id=tS)<>500 THEN
    RAISE EXCEPTION 'P9 tier pricing offer';
  END IF;
  RESET ROLE;

  RAISE NOTICE 'issue_4830_door_pricing_tap: OK';
END;
$test$;

ROLLBACK;
