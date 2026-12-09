-- Issue #4830 slice 2 (part 2): Buy X, get Y free through checkout, tickets,
-- stacking, capacity, the door, refunds, the public payload and Host split.
--   T1  quote -> session -> finalize for 2 paid: 3 tickets, 3 QR codes, a £0
--       free line linked to its paid line, totals and fees on paid only.
--   T2  a client free count is ignored; a tampered digest is refused.
--   T3  stacking defaults: sale price applies, a code is offer_exclusive.
--   T4  all three stacking on: sale, automatic, code listed in order, net 0,
--       discounts add up to list exactly; a forced negative line raises.
--   T5  counted mode nearly full: allow_paid sells 0 free; block refuses.
--   T6  uncounted mode: free outside capacity, paid capacity still holds.
--   T7  review fix 1: counted mode on a dated ticket checks every date.
--   T8  a lapsed hold meeting a full free cap: free_shortfall, paid minted.
--   T9  refunds (D-2): free line refused in p_lines, partial refund cancels
--       the unearned free ticket, a scanned one is kept, a refund commit
--       voids its own paid tickets.
--   T10 door: quote shows the free count, cash sale issues 2 + 1, block
--       refuses and writes nothing.
--   T11 public payload carries the display-only offer (freeLeft).
--   T12 review fix 2: paid_net_cents is net of refunds.
--   T13 flag off: no free object, no free items, codes apply as before.
-- MINGLA-INVARIANT: I-FREE-UNITS-SERVER-OWNED | issue #4830 | Only issue_4830_free_units computes free tickets, addForNext and nextFreeQty; quotes, sessions and the door read it and clients render its numbers (gates: the tampered-quote pg17 test and the client no-arithmetic test).
-- MINGLA-INVARIANT: I-PAID-LINE-NEVER-NEGATIVE | issue #4830 | Every engine line's net per unit and per line is >= 0 and its applied discounts add up exactly to list minus net; issue_4830_assert_line raises discount_line_negative otherwise (called on every line by issue_3872_discount_apply).
-- MINGLA-INVARIANT: I-FREE-CAP-NEVER-EXCEEDED | issue #4830 | Issued free tickets never exceed brand_discounts.free_total_cap: session create counts issued + held under the offer row lock, and finalize re-checks a lapsed hold (T8 here; the probe in the slice 2 delta).
-- FAILS-ON-REVERT: drop the v_day branch in issue_4830_free_units -> T7
-- fails; drop the refund subtraction in issue_4830_event_ticket_split -> T12
-- fails; drop trigger issue_4830_tickets_free_reconcile -> T9 fails; drop the
-- offer_exclusive CASE in issue_3872_discount_apply -> T3 fails.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_owner constant uuid := '48303000-0000-4000-8000-000000000001';
  v_brand constant uuid := '48303000-0000-4000-8100-000000000001';
  v_event constant uuid := '48303000-0000-4000-8200-000000000001';
  v_date  constant uuid := '48303000-0000-4000-8250-000000000001';
  v_event2 constant uuid := '48303000-0000-4000-8200-000000000002';
  v_d1 constant uuid := '48303000-0000-4000-8250-000000000011';
  v_d2 constant uuid := '48303000-0000-4000-8250-000000000012';
  tA constant uuid := '48303000-0000-4000-8300-00000000000a';
  tB constant uuid := '48303000-0000-4000-8300-00000000000b';
  tC constant uuid := '48303000-0000-4000-8300-00000000000c';
  tD constant uuid := '48303000-0000-4000-8300-00000000000d';
  tE constant uuid := '48303000-0000-4000-8300-00000000000e';
  tF constant uuid := '48303000-0000-4000-8300-00000000000f';
  tG constant uuid := '48303000-0000-4000-8300-000000000010';
  v_pepper constant text := 'issue4830-test-pepper-0123456789abcdef0123456789';
  v_phone constant text := '+15555550101';
  v_offer jsonb; v_offer_b jsonb; v_q jsonb; v_s jsonb; v_s2 jsonb; v_f jsonb; v_o jsonb;
  v_session uuid; v_order uuid; v_order2 uuid; v_paid_line uuid; v_free_line uuid;
  v_err text; v_n integer; v_refund uuid; v_net bigint; v_net2 bigint; v_t uuid;
BEGIN
  -- ---------- fixtures ----------
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-s2b-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-s2b-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club test','issue-4830-s2b-brand','USD','stripe','US','US','USD',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_s2b',true,true,'US','usd');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES (v_event,v_brand,v_owner,'S2b Night','issue-4830-s2b-night','event','scheduled','public','UTC','USD'),
         (v_event2,v_brand,v_owner,'S2b Two Nights','issue-4830-s2b-two','event','scheduled','public','UTC','USD');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES (v_date,v_event,now()-interval '1 hour',now()+interval '3 hours','UTC',true);
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (v_d1,v_event2,now()+interval '1 day',now()+interval '1 day 2 hours','UTC',true,'k1'),
         (v_d2,v_event2,now()+interval '2 days',now()+interval '2 days 2 hours','UTC',false,'k2');
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (tA,v_event,'Standard',1000,'USD',false,40,false,1,10,true,true),
         (tB,v_event,'Nearly full',1000,'USD',false,2,false,1,10,true,true),
         (tC,v_event,'On sale',1000,'USD',false,40,false,1,10,true,true),
         (tD,v_event,'Everything stacks',1000,'USD',false,40,false,1,10,true,true),
         (tE,v_event,'Uncounted',1000,'USD',false,2,false,1,10,true,true),
         (tF,v_event,'Capped',1000,'USD',false,40,false,1,10,true,true),
         (tG,v_event2,'Two nights',1000,'USD',false,5,false,1,10,true,true);
  UPDATE public.ticket_types SET valid_occurrence_keys=ARRAY['k1','k2'] WHERE id=tG;

  FOR v_t IN SELECT unnest(ARRAY[tA,tB,tC,tD,tE,tF]) LOOP
    v_offer := public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
      'buyQty',2,'getQty',1,
      'combineWithCodes',v_t=tD,'combineWithAutomatic',v_t=tD,
      'freeCountsTowardCapacity',v_t<>tE,
      'freeTotalCap',CASE WHEN v_t=tF THEN 1 END,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_t))));
    IF v_t=tB THEN v_offer_b := v_offer; END IF;
  END LOOP;

  -- ---------- T1: quote -> session -> finalize ----------
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto',NULL,'buyer1@mingla.test',v_phone,NULL,NULL,false);
  IF (v_q#>>'{lines,0,free,quantity}')::int<>1 OR (v_q->>'netSubtotalCents')::int<>2000 THEN
    RAISE EXCEPTION 'T1 quote: %',v_q;
  END IF;
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer One','buyer1@mingla.test',v_phone,false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2,'freeQty',5)),
    'issue4830-t1',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,v_q->>'quoteDigest');
  v_session := (v_s->>'checkoutSessionId')::uuid;
  IF (v_s->>'totalCents')::int<>2000 OR jsonb_array_length(v_s->'lineItems')<>1
     OR (v_s#>>'{freeItems,0,quantity}')::int<>1
     OR v_s->>'quoteDigest'<>v_q->>'quoteDigest'
     OR (SELECT count(*) FROM public.ticket_checkout_session_items WHERE checkout_session_id=v_session)<>2
     OR (SELECT quantity FROM public.ticket_checkout_session_items
          WHERE checkout_session_id=v_session AND free_with_item_id IS NOT NULL)<>1 THEN
    RAISE EXCEPTION 'T1/T2 session (client freeQty must be ignored): %',v_s;
  END IF;
  v_o := public.issue_1930_ticket_checkout_finalize_base(v_session,'pi_issue4830_t1','ch_issue4830_t1','card',v_pepper,NULL,NULL,false);
  v_order := (v_o->>'orderId')::uuid;
  SELECT id INTO v_paid_line FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NULL;
  SELECT id INTO v_free_line FROM public.order_line_items WHERE order_id=v_order AND free_with_line_item_id IS NOT NULL;
  IF jsonb_array_length(v_o->'tickets')<>3
     OR (SELECT count(DISTINCT qr_code) FROM public.tickets WHERE order_id=v_order)<>3
     OR (SELECT count(*) FROM public.tickets WHERE order_id=v_order AND order_line_item_id=v_paid_line)<>2
     OR (SELECT count(*) FROM public.tickets WHERE order_id=v_order AND order_line_item_id=v_free_line)<>1
     OR (SELECT total_cents FROM public.order_line_items WHERE id=v_free_line)<>0
     OR (SELECT free_with_line_item_id FROM public.order_line_items WHERE id=v_free_line)<>v_paid_line
     OR (SELECT total_cents FROM public.orders WHERE id=v_order)<>2000
     OR (SELECT count(*) FROM public.tickets WHERE order_id=v_order AND outside_capacity)<>0 THEN
    RAISE EXCEPTION 'T1 finalize: %',v_o;
  END IF;

  -- ---------- T2: tampered digest ----------
  v_err := NULL;
  BEGIN
    PERFORM public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Two','buyer2@mingla.test','+15555550102',false,
      jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)),
      'issue4830-t2',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,md5('tampered'));
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'checkout_quote_changed' THEN RAISE EXCEPTION 'T2 tampered digest: %',v_err; END IF;

  -- ---------- T3: stacking defaults ----------
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','sale_price','name','Sale','valueType','set_price','valueMinor',500,'scopeKind','items',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tC))));
  INSERT INTO public.brand_discounts(brand_id,kind,code,name,value_type,value_bps,scope_kind,combines_with,status,created_by)
  VALUES (v_brand,'code','SAVE10','Save ten','percent',1000,'items','any','active',v_owner) RETURNING id INTO v_t;
  INSERT INTO public.brand_discount_targets(discount_id,target_kind,target_id) VALUES (v_t,'ticket_type',tC);
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tC,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto','SAVE10','buyer3@mingla.test',v_phone,NULL,NULL,false);
  IF (v_q#>>'{lines,0,netUnitCents}')::int<>500 OR jsonb_array_length(v_q#>'{lines,0,discounts}')<>1
     OR v_q#>>'{lines,0,discounts,0,kind}'<>'sale_price'
     OR v_q#>>'{codeOutcome,status}'<>'rejected' OR v_q#>>'{codeOutcome,reason}'<>'offer_exclusive'
     OR (v_q#>>'{lines,0,free,quantity}')::int<>1 THEN
    RAISE EXCEPTION 'T3 stacking defaults: %',v_q;
  END IF;

  -- ---------- T4: all three stacking on ----------
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','sale_price','name','Sale D','valueType','set_price','valueMinor',500,'scopeKind','items',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tD))));
  INSERT INTO public.brand_discounts(brand_id,kind,name,value_type,value_bps,scope_kind,combines_with,status,created_by)
  VALUES (v_brand,'automatic','Twenty off','percent',2000,'items','any','active',v_owner) RETURNING id INTO v_t;
  INSERT INTO public.brand_discount_targets(discount_id,target_kind,target_id) VALUES (v_t,'ticket_type',tD);
  INSERT INTO public.brand_discounts(brand_id,kind,code,name,value_type,value_minor,currency,scope_kind,combines_with,status,created_by)
  VALUES (v_brand,'code','FIVEOFF','Five off','amount',500,'USD','items','any','active',v_owner) RETURNING id INTO v_t;
  INSERT INTO public.brand_discount_targets(discount_id,target_kind,target_id) VALUES (v_t,'ticket_type',tD);
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tD,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto','FIVEOFF','buyer4@mingla.test',v_phone,NULL,NULL,false);
  IF (v_q#>>'{lines,0,netUnitCents}')::int<>0 OR (v_q#>>'{lines,0,lineNetCents}')::int<>0
     OR jsonb_array_length(v_q#>'{lines,0,discounts}')<>3
     OR (v_q#>>'{lines,0,discounts,0,perUnitMinor}')::int<>500 OR v_q#>>'{lines,0,discounts,0,kind}'<>'sale_price'
     OR (v_q#>>'{lines,0,discounts,1,perUnitMinor}')::int<>100 OR v_q#>>'{lines,0,discounts,1,kind}'<>'automatic'
     OR (v_q#>>'{lines,0,discounts,2,perUnitMinor}')::int<>400 OR v_q#>>'{lines,0,discounts,2,kind}'<>'code' THEN
    RAISE EXCEPTION 'T4 all three: %',v_q;
  END IF;
  v_err := NULL;
  BEGIN
    PERFORM public.issue_4830_assert_line('{"listUnitMinor":1000,"netUnitMinor":-100,"qty":1,"applied":[{"perUnitMinor":1100}]}'::jsonb);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'discount_line_negative' THEN RAISE EXCEPTION 'T4 forced negative: %',v_err; END IF;
  v_err := NULL;
  BEGIN
    PERFORM public.issue_4830_assert_line('{"listUnitMinor":1000,"netUnitMinor":400,"qty":1,"applied":[{"perUnitMinor":500}]}'::jsonb);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'discount_line_negative' THEN RAISE EXCEPTION 'T4 sum mismatch: %',v_err; END IF;

  -- ---------- T5: counted mode nearly full ----------
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tB,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto',NULL,'buyer5@mingla.test',v_phone,NULL,NULL,false);
  IF (v_q#>>'{lines,0,free,quantity}')::int<>0 OR v_q#>>'{lines,0,free,reason}'<>'capacity'
     OR (v_q#>>'{lines,0,free,earnedQty}')::int<>1 OR (v_q#>>'{lines,0,free,blocked}')::boolean THEN
    RAISE EXCEPTION 'T5 allow_paid quote: %',v_q;
  END IF;
  UPDATE public.brand_discounts SET near_full_behaviour='block' WHERE id=(v_offer_b->>'id')::uuid;
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tB,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto',NULL,'buyer5@mingla.test',v_phone,NULL,NULL,false);
  IF NOT (v_q#>>'{lines,0,free,blocked}')::boolean THEN RAISE EXCEPTION 'T5 block quote: %',v_q; END IF;
  v_err := NULL;
  BEGIN
    PERFORM public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Five','buyer5@mingla.test',v_phone,false,
      jsonb_build_array(jsonb_build_object('ticketTypeId',tB,'quantity',2)),
      'issue4830-t5',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_free_no_room' THEN RAISE EXCEPTION 'T5 block session: %',v_err; END IF;
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Five','buyer5@mingla.test',v_phone,false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tB,'quantity',1)),
    'issue4830-t5b',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  IF v_s->>'status'<>'requires_payment' OR jsonb_array_length(v_s->'freeItems')<>0 THEN
    RAISE EXCEPTION 'T5 one paid sells: %',v_s;
  END IF;

  -- ---------- T6: uncounted mode ----------
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Six','buyer6@mingla.test','+15555550106',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tE,'quantity',2)),
    'issue4830-t6',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  v_o := public.issue_1930_ticket_checkout_finalize_base((v_s->>'checkoutSessionId')::uuid,'pi_issue4830_t6','ch_issue4830_t6','card',v_pepper,NULL,NULL,false);
  IF (SELECT count(*) FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid)<>3
     OR (SELECT count(*) FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid AND outside_capacity)<>1
     OR public.issue_2491_derived_sold(tE)<>2 THEN
    RAISE EXCEPTION 'T6 uncounted order: %',v_o;
  END IF;
  v_err := NULL;
  BEGIN
    PERFORM public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Six b','buyer6b@mingla.test','+15555550116',false,
      jsonb_build_array(jsonb_build_object('ticketTypeId',tE,'quantity',1)),
      'issue4830-t6b',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'ticket_capacity_exceeded' THEN RAISE EXCEPTION 'T6 paid past capacity: %',v_err; END IF;
  v_err := NULL;
  BEGIN
    UPDATE public.tickets SET outside_capacity=true
     WHERE order_id=(v_o->>'orderId')::uuid AND NOT outside_capacity AND ctid=(
       SELECT ctid FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid AND NOT outside_capacity LIMIT 1);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'outside_capacity_needs_free_line' THEN RAISE EXCEPTION 'T6 guard: %',v_err; END IF;

  -- ---------- T7: review fix 1, per date ----------
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_phone,buyer_phone_e164,total_cents,currency,payment_method,payment_status,source)
  VALUES ('48303000-0000-4000-8400-000000000007',v_event2,'night1@mingla.test','+15555550107','+15555550107',3000,'USD','online_card','paid','online_checkout');
  FOR v_n IN 1..3 LOOP
    v_t := gen_random_uuid();
    INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,qr_code,status,approval_status)
    VALUES (v_t,'48303000-0000-4000-8400-000000000007',tG,v_event2,'t7:'||v_t,'valid','auto');
    INSERT INTO public.ticket_event_dates(ticket_id,event_date_id) VALUES (v_t,v_d1);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  v_offer := public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Two nights offer','scopeKind','items','buyQty',2,'getQty',1,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tG))));
  v_f := public.issue_4830_free_units(tG,2,'{}'::jsonb,now(),false,
    jsonb_build_object('paidQty',2,'dayQty',jsonb_build_object(v_d1::text,2,v_d2::text,2),'dayMode','all','unitMult',1));
  IF (v_f->>'freeQty')::int<>0 OR v_f->>'reason'<>'capacity' THEN
    RAISE EXCEPTION 'T7 night 1 has no room for the free ticket: %',v_f;
  END IF;
  v_f := public.issue_4830_free_units(tG,2,'{}'::jsonb,now(),false,
    jsonb_build_object('paidQty',2,'dayQty',jsonb_build_object(v_d2::text,2),'dayMode','all','unitMult',1));
  IF (v_f->>'freeQty')::int<>1 THEN RAISE EXCEPTION 'T7 night 2 alone has room: %',v_f; END IF;
  v_f := public.issue_4830_line_ctx(jsonb_build_object('ticketTypeId',tG,'quantity',2),
    jsonb_build_array(v_d1,v_d2),jsonb_build_object('dayCount',2,'dayIds',jsonb_build_array(v_d1,v_d2)),4);
  IF v_f->>'dayMode'<>'all' OR NOT (v_f->'dayQty' ? v_d1::text) OR (v_f->>'paidQty')::int<>2 THEN
    RAISE EXCEPTION 'T7 line ctx: %',v_f;
  END IF;

  -- ---------- T8: lapsed hold meets a full free cap ----------
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer A','buyera@mingla.test','+15555550201',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tF,'quantity',2)),
    'issue4830-t8a',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  IF (v_s#>>'{freeItems,0,quantity}')::int<>1 THEN RAISE EXCEPTION 'T8 A holds the free unit: %',v_s; END IF;
  v_s2 := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer B','buyerb@mingla.test','+15555550202',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tF,'quantity',2)),
    'issue4830-t8b0',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  IF jsonb_array_length(v_s2->'freeItems')<>0 THEN RAISE EXCEPTION 'T8 cap held by A: %',v_s2; END IF;
  UPDATE public.ticket_checkout_sessions SET status='expired' WHERE id=(v_s2->>'checkoutSessionId')::uuid;
  UPDATE public.ticket_checkout_sessions SET expires_at=now()-interval '1 second' WHERE id=(v_s->>'checkoutSessionId')::uuid;
  v_s2 := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer B','buyerb@mingla.test','+15555550202',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tF,'quantity',2)),
    'issue4830-t8b',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  PERFORM public.issue_1930_ticket_checkout_finalize_base((v_s2->>'checkoutSessionId')::uuid,'pi_issue4830_t8b','ch_t8b','card',v_pepper,NULL,NULL,false);
  v_o := public.issue_1930_ticket_checkout_finalize_base((v_s->>'checkoutSessionId')::uuid,'pi_issue4830_t8a','ch_t8a','card',v_pepper,NULL,NULL,false);
  IF (SELECT count(*) FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid)<>2
     OR (SELECT free_shortfall FROM public.order_line_items WHERE order_id=(v_o->>'orderId')::uuid AND free_with_line_item_id IS NULL)<>1
     OR (SELECT count(*) FROM public.tickets tk JOIN public.order_line_items l ON l.id=tk.order_line_item_id
          WHERE l.offer_discount_id IS NOT NULL AND tk.ticket_type_id=tF)<>1 THEN
    RAISE EXCEPTION 'T8 lapsed hold: %',v_o;
  END IF;

  -- ---------- T9: refunds (D-2) ----------
  v_err := NULL;
  BEGIN
    PERFORM public.issue_3872_refund_server_lines(v_order,jsonb_build_array(jsonb_build_object('order_line_item_id',v_free_line,'quantity',1)));
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'free_line_not_refundable' THEN RAISE EXCEPTION 'T9 free line refused: %',v_err; END IF;
  -- Partial: refunding 1 of 2 paid cancels the free ticket.
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  INSERT INTO public.refunds(order_id,amount_cents,currency,reason,initiated_by,status)
  VALUES (v_order,1000,'USD','issue 4830 test',v_owner,'pending') RETURNING id INTO v_refund;
  INSERT INTO public.refund_line_items(refund_id,order_line_item_id,ticket_type_id,quantity,amount_cents)
  VALUES (v_refund,v_paid_line,tA,1,1000);
  PERFORM public.biz_refund_order_commit(v_refund,'re_issue4830_t9',0,'succeeded');
  IF (SELECT count(*) FROM public.tickets WHERE order_line_item_id=v_paid_line AND status='refunded')<>1
     OR (SELECT count(*) FROM public.tickets WHERE order_line_item_id=v_paid_line AND status='valid')<>1
     OR (SELECT count(*) FROM public.tickets WHERE order_line_item_id=v_free_line AND status='void')<>1 THEN
    RAISE EXCEPTION 'T9 partial refund: %',(SELECT jsonb_agg(jsonb_build_object('l',order_line_item_id,'s',status)) FROM public.tickets WHERE order_id=v_order);
  END IF;
  PERFORM set_config('request.jwt.claim.sub','',true);
  -- A scanned free ticket is kept.
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Nine','buyer9@mingla.test','+15555550109',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)),
    'issue4830-t9',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  v_o := public.issue_1930_ticket_checkout_finalize_base((v_s->>'checkoutSessionId')::uuid,'pi_issue4830_t9','ch_t9','card',v_pepper,NULL,NULL,false);
  v_order2 := (v_o->>'orderId')::uuid;
  UPDATE public.tickets SET status='used', used_at=now()
   WHERE order_id=v_order2 AND order_line_item_id IN (SELECT id FROM public.order_line_items WHERE order_id=v_order2 AND free_with_line_item_id IS NOT NULL);
  UPDATE public.tickets SET status='refunded'
   WHERE id=(SELECT t.id FROM public.tickets t JOIN public.order_line_items l ON l.id=t.order_line_item_id
              WHERE t.order_id=v_order2 AND l.free_with_line_item_id IS NULL LIMIT 1);
  IF (SELECT count(*) FROM public.tickets t JOIN public.order_line_items l ON l.id=t.order_line_item_id
       WHERE t.order_id=v_order2 AND l.free_with_line_item_id IS NOT NULL AND t.status='used')<>1
     OR NOT ((SELECT metadata FROM public.orders WHERE id=v_order2) ? 'free_over_earned') THEN
    RAISE EXCEPTION 'T9 scanned free ticket kept and noted';
  END IF;
  -- Full: every paid ticket refunded cancels every unscanned free ticket.
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Ten','buyer10@mingla.test','+15555550110',false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',4)),
    'issue4830-t9c',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  v_o := public.issue_1930_ticket_checkout_finalize_base((v_s->>'checkoutSessionId')::uuid,'pi_issue4830_t9c','ch_t9c','card',v_pepper,NULL,NULL,false);
  IF jsonb_array_length(v_o->'tickets')<>6 THEN RAISE EXCEPTION 'T9 4 paid gives 2 free: %',v_o; END IF;
  UPDATE public.tickets SET status='refunded' WHERE id=(SELECT t.id FROM public.tickets t JOIN public.order_line_items l ON l.id=t.order_line_item_id
     WHERE t.order_id=(v_o->>'orderId')::uuid AND l.free_with_line_item_id IS NULL AND t.status='valid' LIMIT 1);
  IF (SELECT count(*) FROM public.tickets t JOIN public.order_line_items l ON l.id=t.order_line_item_id
       WHERE t.order_id=(v_o->>'orderId')::uuid AND l.free_with_line_item_id IS NOT NULL AND t.status='valid')<>1 THEN
    RAISE EXCEPTION 'T9 refunding 1 of 4 cancels 1 of 2 free';
  END IF;
  UPDATE public.tickets t SET status='refunded' FROM public.order_line_items l
   WHERE l.id=t.order_line_item_id AND t.order_id=(v_o->>'orderId')::uuid AND l.free_with_line_item_id IS NULL AND t.status='valid';
  IF (SELECT count(*) FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid AND status IN ('valid','used'))<>0 THEN
    RAISE EXCEPTION 'T9 full refund cancels every free ticket';
  END IF;

  -- ---------- T10: door ----------
  v_q := public.issue_4271_door_quote_lines(v_event,v_date,jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)));
  IF (v_q#>>'{lines,0,freeQuantity}')::int<>1 OR (v_q->>'subtotalCents')::int<>2000 THEN
    RAISE EXCEPTION 'T10 door quote: %',v_q;
  END IF;
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  v_o := public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tA,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48303000-0000-4000-8500-000000000001');
  IF jsonb_array_length(v_o->'ticketIds')<>3
     OR (SELECT total_cents FROM public.orders WHERE id=(v_o->>'orderId')::uuid)<>2000
     OR (SELECT count(*) FROM public.order_line_items WHERE order_id=(v_o->>'orderId')::uuid AND free_with_line_item_id IS NOT NULL AND total_cents=0)<>1
     OR (SELECT count(*) FROM public.tickets WHERE order_id=(v_o->>'orderId')::uuid AND order_line_item_id IS NULL)<>0 THEN
    RAISE EXCEPTION 'T10 door sale: %',v_o;
  END IF;
  SELECT count(*) INTO v_n FROM public.orders WHERE event_id=v_event;
  v_err := NULL;
  BEGIN
    PERFORM public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tB,'quantity',2)),
      'cash',NULL,NULL,NULL,NULL,'48303000-0000-4000-8500-000000000002');
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_free_no_room' OR (SELECT count(*) FROM public.orders WHERE event_id=v_event)<>v_n THEN
    RAISE EXCEPTION 'T10 door block: %',v_err;
  END IF;

  -- ---------- T11: public payload ----------
  v_f := public.issue_4830_offer_json(tF);
  IF (v_f#>>'{offer,buy}')::int<>2 OR (v_f#>>'{offer,freeLeft}')::int<>0 THEN RAISE EXCEPTION 'T11 offer json: %',v_f; END IF;
  v_f := public.issue_3872_enrich_public_ticket_payload(json_build_object('tickets',json_build_array(json_build_object('id',tA))),'tickets','id')::jsonb;
  IF (v_f#>>'{tickets,0,offer,get}')::int<>1 OR v_f#>'{tickets,0,offer}' ? 'freeLeft' THEN
    RAISE EXCEPTION 'T11 enrich: %',v_f;
  END IF;

  -- ---------- T12: review fix 2 ----------
  SELECT paid_net_cents INTO v_net FROM public.issue_4830_event_ticket_split(v_event) WHERE ticket_type_id=tA;
  INSERT INTO public.refunds(order_id,amount_cents,currency,reason,initiated_by,status)
  VALUES (v_order2,1000,'USD','issue 4830 split',v_owner,'succeeded') RETURNING id INTO v_refund;
  INSERT INTO public.refund_line_items(refund_id,order_line_item_id,ticket_type_id,quantity,amount_cents)
  SELECT v_refund,id,tA,1,1000 FROM public.order_line_items WHERE order_id=v_order2 AND free_with_line_item_id IS NULL;
  SELECT paid_net_cents INTO v_net2 FROM public.issue_4830_event_ticket_split(v_event) WHERE ticket_type_id=tA;
  IF v_net2<>v_net-1000 THEN RAISE EXCEPTION 'T12 paid net not net of refunds: % then %',v_net,v_net2; END IF;
  PERFORM set_config('request.jwt.claim.sub','',true);

  -- ---------- T13: flag off ----------
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='buy_x_get_y_enabled';
  v_q := public.issue_3872_ticket_quote(v_event,jsonb_build_array(jsonb_build_object('ticketTypeId',tC,'quantity',2)),
    NULL,NULL,NULL,NULL,'auto','SAVE10','buyer13@mingla.test',v_phone,NULL,NULL,false);
  IF v_q#>'{lines,0}' ? 'free' OR v_q#>>'{codeOutcome,status}'<>'applied'
     OR public.issue_4830_line_exclusions(tC,now())<>'[]'::jsonb
     OR public.issue_4830_offer_json(tA)<>'{}'::jsonb THEN
    RAISE EXCEPTION 'T13 flag off quote: %',v_q;
  END IF;
  v_s := public.biz_ticket_checkout_create_session(v_event,NULL,'Buyer Thirteen','buyer13@mingla.test',v_phone,false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)),
    'issue4830-t13',now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL);
  IF jsonb_array_length(v_s->'freeItems')<>0
     OR (SELECT count(*) FROM public.ticket_checkout_session_items WHERE checkout_session_id=(v_s->>'checkoutSessionId')::uuid)<>1 THEN
    RAISE EXCEPTION 'T13 flag off session: %',v_s;
  END IF;

  RAISE NOTICE 'issue_4830_bxgy_checkout: OK';
END;
$test$;

ROLLBACK;
