-- Issue #4830 pass 3: the Host reads (migration 20290110044830).
--   H1 issue_4830_event_free_tickets: free tickets per order line, and those
--      outside capacity; an outsider is refused.
--   H2 issue_4830_refund_free_preview: refunding 1 of 2 paid cancels the free
--      ticket; nothing picked keeps it; a free line is refused; an outsider
--      is refused.
--   H3 a scanned free ticket is kept ("Already scanned, so it's kept").
--   H4 the preview is what the refund applies: 1 of 4 paid refunded -> the
--      preview says 1 of 2 free cancelled, and voiding that paid ticket
--      (as the refund commit does) leaves exactly 1 valid free ticket.
--   H5 issue_4830_event_offer_usage: free tickets given and the total cap.
--   H6 issue_4830_door_refund_quote: the amount is the server's line amount;
--      a free line, an over-quantity and an outsider are refused.
--   H7 admin_get_order marks the free line with free_with_line_item_id.
-- MINGLA-INVARIANT: I-FREE-PLAN-ONE-OWNER | issue #4830 | issue_4830_reconcile_free and issue_4830_refund_free_preview both read issue_4830_free_plan; gate: issue_4830_host_reads.implementor.pg17.test.sql H2-H4.
-- MINGLA-INVARIANT: I-FREE-NEVER-EXCEEDS-EARNED | issue #4830 | After any refund or cancellation the valid free tickets on a free line never exceed floor(kept paid / buy) x get; issue_4830_reconcile_free applies issue_4830_free_plan (never a scanned ticket) from the tickets status trigger.
-- FAILS-ON-REVERT: drop the p_paid_refund term in issue_4830_free_plan -> H2;
-- drop the outside_capacity filter -> H1; drop the used-ticket rule -> H3;
-- return free_given as 0 -> H5; door quote without the line owner -> H6;
-- admin_get_order without free_with_line_item_id -> H7.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_owner constant uuid := '48305000-0000-4000-8000-000000000001';
  v_other constant uuid := '48305000-0000-4000-8000-000000000002';
  v_brand constant uuid := '48305000-0000-4000-8100-000000000001';
  v_event constant uuid := '48305000-0000-4000-8200-000000000001';
  v_date  constant uuid := '48305000-0000-4000-8250-000000000001';
  tC constant uuid := '48305000-0000-4000-8300-000000000001';
  tU constant uuid := '48305000-0000-4000-8300-000000000002';
  v_t uuid; v_o jsonb; v_r jsonb; v_err text;
  oA uuid; oB uuid; oC uuid; pA uuid; fA uuid; pB uuid; fB uuid; pC uuid; fC uuid;
  v_n integer; v_m integer;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-s2d-owner@mingla.test'),
                                          (v_other,'issue4830-s2d-other@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-s2d-owner@mingla.test'),
                                                       (v_other,'issue4830-s2d-other@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club test','issue-4830-s2d-brand','GBP','stripe','GB','GB','GBP',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_s2d',true,true,'GB','gbp');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES (v_event,v_brand,v_owner,'S2d Night','issue-4830-s2d-night','event','scheduled','public','UTC','GBP');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES (v_date,v_event,now()-interval '1 hour',now()+interval '3 hours','UTC',true);
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (tC,v_event,'Counted',1000,'GBP',false,40,false,1,10,true,true),
         (tU,v_event,'Uncounted',1000,'GBP',false,40,false,1,10,true,true);
  FOR v_t IN SELECT unnest(ARRAY[tC,tU]) LOOP
    PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
      'buyQty',2,'getQty',1,'freeCountsTowardCapacity',v_t=tC,
      'freeTotalCap',CASE WHEN v_t=tU THEN 50 END,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_t))));
  END LOOP;

  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  v_o := public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tC,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48305000-0000-4000-8500-000000000001');
  oA := (v_o->>'orderId')::uuid;
  v_o := public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tU,'quantity',2)),
    'cash',NULL,NULL,NULL,NULL,'48305000-0000-4000-8500-000000000002');
  oB := (v_o->>'orderId')::uuid;
  v_o := public.biz_door_sale_record(v_event,v_date,jsonb_build_array(jsonb_build_object('ticket_type_id',tC,'quantity',4)),
    'cash',NULL,NULL,NULL,NULL,'48305000-0000-4000-8500-000000000003');
  oC := (v_o->>'orderId')::uuid;
  SELECT id INTO pA FROM public.order_line_items WHERE order_id=oA AND free_with_line_item_id IS NULL;
  SELECT id INTO fA FROM public.order_line_items WHERE order_id=oA AND free_with_line_item_id IS NOT NULL;
  SELECT id INTO pB FROM public.order_line_items WHERE order_id=oB AND free_with_line_item_id IS NULL;
  SELECT id INTO fB FROM public.order_line_items WHERE order_id=oB AND free_with_line_item_id IS NOT NULL;
  SELECT id INTO pC FROM public.order_line_items WHERE order_id=oC AND free_with_line_item_id IS NULL;
  SELECT id INTO fC FROM public.order_line_items WHERE order_id=oC AND free_with_line_item_id IS NOT NULL;
  -- Door sales check guests in; these orders stand in for online orders, so
  -- their tickets start unscanned.
  UPDATE public.tickets SET status='valid', used_at=NULL WHERE order_id IN (oA,oB,oC);
  IF fA IS NULL OR fB IS NULL OR fC IS NULL THEN
    RAISE EXCEPTION 'fixture: free lines missing';
  END IF;

  -- ---------- H1: free tickets per order line ----------
  SELECT free_qty, outside_capacity_qty INTO v_n, v_m FROM public.issue_4830_event_free_tickets(v_event) WHERE order_line_item_id=fA;
  IF v_n<>1 OR v_m<>0 THEN RAISE EXCEPTION 'H1 counted line: % %',v_n,v_m; END IF;
  SELECT free_qty, outside_capacity_qty INTO v_n, v_m FROM public.issue_4830_event_free_tickets(v_event) WHERE order_line_item_id=fB;
  IF v_n<>1 OR v_m<>1 THEN RAISE EXCEPTION 'H1 outside line: % %',v_n,v_m; END IF;
  IF (SELECT count(*) FROM public.issue_4830_event_free_tickets(v_event))<>3 THEN
    RAISE EXCEPTION 'H1 rows';
  END IF;

  -- ---------- H2: refund preview of D-2 ----------
  v_r := public.issue_4830_refund_free_preview(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',pA,'quantity',1)));
  IF (v_r#>>'{free_lines,0,order_line_item_id}')::uuid<>fA OR (v_r#>>'{free_lines,0,cancelled}')::int<>1
     OR (v_r#>>'{free_lines,0,kept}')::int<>0 OR (v_r#>>'{free_lines,0,scanned_kept}')::int<>0 THEN
    RAISE EXCEPTION 'H2 refund 1 of 2: %',v_r;
  END IF;
  v_r := public.issue_4830_refund_free_preview(oA, '[]'::jsonb);
  IF (v_r#>>'{free_lines,0,cancelled}')::int<>0 OR (v_r#>>'{free_lines,0,kept}')::int<>1 THEN
    RAISE EXCEPTION 'H2 nothing picked: %',v_r;
  END IF;
  BEGIN
    PERFORM public.issue_4830_refund_free_preview(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',fA,'quantity',1)));
    RAISE EXCEPTION 'H2 free line accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'free_line_not_refundable' THEN RAISE EXCEPTION 'H2 free line: %',v_err; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_other::text,true);
  BEGIN
    PERFORM public.issue_4830_refund_free_preview(oA, '[]'::jsonb);
    RAISE EXCEPTION 'H2 outsider read';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'permission_denied' THEN RAISE EXCEPTION 'H2 outsider: %',v_err; END IF;
  END;
  BEGIN
    PERFORM public.issue_4830_event_free_tickets(v_event);
    RAISE EXCEPTION 'H1 outsider read';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'insufficient_permission' THEN RAISE EXCEPTION 'H1 outsider: %',v_err; END IF;
  END;
  BEGIN
    PERFORM public.issue_4830_event_offer_usage(v_event);
    RAISE EXCEPTION 'H5 outsider read';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'insufficient_permission' THEN RAISE EXCEPTION 'H5 outsider: %',v_err; END IF;
  END;
  BEGIN
    PERFORM public.issue_4830_door_refund_quote(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',pA,'quantity',1)));
    RAISE EXCEPTION 'H6 outsider read';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'door_access_denied' THEN RAISE EXCEPTION 'H6 outsider: %',v_err; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

  -- ---------- H3: a scanned free ticket is kept ----------
  UPDATE public.tickets SET status='used', used_at=now() WHERE order_line_item_id=fB;
  v_r := public.issue_4830_refund_free_preview(oB, jsonb_build_array(jsonb_build_object('order_line_item_id',pB,'quantity',1)));
  IF (v_r#>>'{free_lines,0,cancelled}')::int<>0 OR (v_r#>>'{free_lines,0,scanned_kept}')::int<>1
     OR (v_r#>>'{free_lines,0,kept}')::int<>1 THEN
    RAISE EXCEPTION 'H3 scanned: %',v_r;
  END IF;

  -- ---------- H4: the preview is what the refund applies ----------
  v_r := public.issue_4830_refund_free_preview(oC, jsonb_build_array(jsonb_build_object('order_line_item_id',pC,'quantity',1)));
  IF (v_r#>>'{free_lines,0,quantity}')::int<>2 OR (v_r#>>'{free_lines,0,cancelled}')::int<>1
     OR (v_r#>>'{free_lines,0,kept}')::int<>1 THEN
    RAISE EXCEPTION 'H4 preview 1 of 4: %',v_r;
  END IF;
  UPDATE public.tickets SET status='void'
   WHERE id=(SELECT id FROM public.tickets WHERE order_line_item_id=pC AND status='valid' ORDER BY created_at LIMIT 1);
  IF (SELECT count(*) FROM public.tickets WHERE order_line_item_id=fC AND status='valid')<>1 THEN
    RAISE EXCEPTION 'H4 applied differs from preview';
  END IF;

  -- ---------- H5: free tickets given ----------
  SELECT free_given INTO v_n FROM public.issue_4830_event_offer_usage(v_event) WHERE ticket_type_id=tC;
  IF v_n<>2 THEN RAISE EXCEPTION 'H5 counted given: %',v_n; END IF;
  SELECT free_given, free_total_cap INTO v_n, v_m FROM public.issue_4830_event_offer_usage(v_event) WHERE ticket_type_id=tU;
  IF v_n<>1 OR v_m<>50 THEN RAISE EXCEPTION 'H5 capped: % of %',v_n,v_m; END IF;

  -- ---------- H6: door refund amount from the server ----------
  v_r := public.issue_4830_door_refund_quote(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',pA,'quantity',1)));
  IF (v_r->>'amount_cents')::int<>(SELECT unit_price_cents FROM public.order_line_items WHERE id=pA)
     OR (v_r->>'amount_cents')::int<=0 OR NOT (v_r->>'within_remaining')::boolean OR v_r->>'currency'<>'GBP' THEN
    RAISE EXCEPTION 'H6 amount: %',v_r;
  END IF;
  BEGIN
    PERFORM public.issue_4830_door_refund_quote(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',fA,'quantity',1)));
    RAISE EXCEPTION 'H6 free line accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'free_line_not_refundable' THEN RAISE EXCEPTION 'H6 free line: %',v_err; END IF;
  END;
  BEGIN
    PERFORM public.issue_4830_door_refund_quote(oA, jsonb_build_array(jsonb_build_object('order_line_item_id',pA,'quantity',3)));
    RAISE EXCEPTION 'H6 over quantity accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err<>'door_refund_amount_invalid' THEN RAISE EXCEPTION 'H6 over quantity: %',v_err; END IF;
  END;

  -- ---------- H7: the admin's read-only free line ----------
  INSERT INTO public.admin_users(email,status) VALUES ('issue4830-s2d-other@mingla.test','active');
  PERFORM set_config('request.jwt.claim.sub',v_other::text,true);
  v_r := public.admin_get_order(oA);
  IF (SELECT count(*) FROM jsonb_array_elements(v_r->'line_items') li
       WHERE li->>'order_line_item_id'=fA::text AND li->>'free_with_line_item_id'=pA::text)<>1
     OR (SELECT count(*) FROM jsonb_array_elements(v_r->'line_items') li
          WHERE li->>'order_line_item_id'=pA::text AND li->'free_with_line_item_id'='null'::jsonb)<>1 THEN
    RAISE EXCEPTION 'H7 admin line items: %',v_r->'line_items';
  END IF;
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

  RAISE NOTICE 'issue_4830_host_reads: OK';
END;
$test$;

ROLLBACK;
