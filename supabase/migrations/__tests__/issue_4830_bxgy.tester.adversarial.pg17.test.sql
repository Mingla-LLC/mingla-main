-- Issue #4830 TESTER adversarial suite: angles the implementor suites do not take.
--   A1  the offer is edited (Buy 2 -> Buy 3) between quote and session: the
--       quote digest no longer matches (checkout_quote_changed); edited between
--       session and finalize: the live hold's free count is honoured.
--   A2  the flag is switched off between quote and session: the old quote is
--       refused, a fresh quote has no free object; a session held while the
--       flag was on still mints its free ticket at finalize.
--   A3  a Naira event: the free line is a 0 line in NGN, the order and paid
--       line stay NGN, no money moves on the free line.
--   A4  a 0-price ticket cannot carry an offer (offer_needs_paid_ticket), and a
--       ticket whose price later drops to 0 earns nothing.
--   A5  a free line can never be refunded directly: refund_preview,
--       biz_refund_order and the door refund quote all refuse it.
--   A6  a transferred (claimed) free ticket survives a partial refund while an
--       untransferred one is cancelled first; a full refund cancels both.
--   A7  free_total_cap reached exactly by sequential buyers: the 3rd buyer gets
--       0 free with reason offer_cap and no add-more hint.
--   A8  per-date counted capacity at the exact boundary on a multi-day ticket.
--   A9  uncounted mode (free outside capacity): a live hold's free units must
--       not use up paid capacity at session create (spec C-1 / C-3).
-- Each case records PASS/FAIL in a temp table; the last block raises on any FAIL.
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE t4830_result(c text PRIMARY KEY, ok boolean, detail text);

DO $fx$
DECLARE
  v_owner constant uuid := '48309000-0000-4000-8000-000000000001';
  v_brand constant uuid := '48309000-0000-4000-8100-000000000001';
  v_t uuid;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-tester-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-tester-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club tester','issue-4830-tester-brand','USD','stripe','US','US','USD',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_tester',true,true,'US','usd');
  -- A Naira brand for A3 (an event's currency follows its brand's).
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES ('48309000-0000-4000-8100-000000000002',v_owner,'Lantern Room tester','issue-4830-tester-brand-ngn','NGN','paystack','NG','NG','NGN',now()-interval '1 day');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES ('48309000-0000-4000-8100-000000000002','discounts','pilot');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES ('48309000-0000-4000-8200-000000000001',v_brand,v_owner,'Tester Night','issue-4830-tester-night','event','scheduled','public','UTC','USD'),
         ('48309000-0000-4000-8200-000000000002',v_brand,v_owner,'Tester Two Nights','issue-4830-tester-two','event','scheduled','public','UTC','USD'),
         ('48309000-0000-4000-8200-000000000003','48309000-0000-4000-8100-000000000002',v_owner,'Tester Naira','issue-4830-tester-ngn','event','scheduled','public','Africa/Lagos','NGN');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES ('48309000-0000-4000-8250-000000000001','48309000-0000-4000-8200-000000000001',now()+interval '1 day',now()+interval '1 day 3 hours','UTC',true),
         ('48309000-0000-4000-8250-000000000003','48309000-0000-4000-8200-000000000003',now()+interval '1 day',now()+interval '1 day 3 hours','Africa/Lagos',true);
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES ('48309000-0000-4000-8250-000000000011','48309000-0000-4000-8200-000000000002',now()+interval '1 day',now()+interval '1 day 2 hours','UTC',true,'k1'),
         ('48309000-0000-4000-8250-000000000012','48309000-0000-4000-8200-000000000002',now()+interval '2 days',now()+interval '2 days 2 hours','UTC',false,'k2');
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES ('48309000-0000-4000-8300-0000000000a1','48309000-0000-4000-8200-000000000001','Edited',1000,'USD',false,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a2','48309000-0000-4000-8200-000000000001','Flag',1000,'USD',false,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a3','48309000-0000-4000-8200-000000000003','Naira',500000,'NGN',false,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a4','48309000-0000-4000-8200-000000000001','Zero',0,'USD',true,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a5','48309000-0000-4000-8200-000000000001','Refunds',1000,'USD',false,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a7','48309000-0000-4000-8200-000000000001','Cap two',1000,'USD',false,40,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a8','48309000-0000-4000-8200-000000000002','Two nights',1000,'USD',false,3,false,1,10,true,true),
         ('48309000-0000-4000-8300-0000000000a9','48309000-0000-4000-8200-000000000001','Uncounted',1000,'USD',false,3,false,1,10,true,true);
  UPDATE public.ticket_types SET valid_occurrence_keys=ARRAY['k1','k2'] WHERE id='48309000-0000-4000-8300-0000000000a8';
  FOR v_t IN SELECT unnest(ARRAY['48309000-0000-4000-8300-0000000000a1','48309000-0000-4000-8300-0000000000a2',
      '48309000-0000-4000-8300-0000000000a3','48309000-0000-4000-8300-0000000000a5','48309000-0000-4000-8300-0000000000a7',
      '48309000-0000-4000-8300-0000000000a8','48309000-0000-4000-8300-0000000000a9']::uuid[]) LOOP
    PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',CASE WHEN v_t='48309000-0000-4000-8300-0000000000a3'::uuid THEN '48309000-0000-4000-8100-000000000002'::uuid ELSE v_brand END,
      'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
      'buyQty',2,'getQty',1,
      'freeCountsTowardCapacity',v_t<>'48309000-0000-4000-8300-0000000000a9'::uuid,
      'freeTotalCap',CASE WHEN v_t='48309000-0000-4000-8300-0000000000a7'::uuid THEN 2 END,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_t))));
  END LOOP;
END;
$fx$;

-- helpers (dropped by the ROLLBACK)
CREATE FUNCTION pg_temp.q(p_event uuid, p_tt uuid, p_qty int, p_email text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_3872_ticket_quote(p_event,jsonb_build_array(jsonb_build_object('ticketTypeId',p_tt,'quantity',p_qty)),
    NULL,NULL,NULL,NULL,'auto',NULL,p_email,NULL,NULL,NULL,false) $$;
CREATE FUNCTION pg_temp.s(p_event uuid, p_tt uuid, p_qty int, p_email text, p_digest text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.biz_ticket_checkout_create_session(p_event,NULL,'Tester Buyer',p_email,
    '+1555556'||lpad((abs(hashtext(p_email))%10000)::text,4,'0'),false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',p_tt,'quantity',p_qty)),
    'issue4830-tester-'||md5(p_email||p_qty||clock_timestamp()::text),now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,p_digest) $$;
CREATE FUNCTION pg_temp.f(p_s jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_1930_ticket_checkout_finalize_base((p_s->>'checkoutSessionId')::uuid,
    'pi_t4830_'||md5(p_s->>'checkoutSessionId'),'ch_t4830_'||md5(p_s->>'checkoutSessionId'),'card',
    'issue4830-test-pepper-0123456789abcdef0123456789',NULL,NULL,false) $$;
CREATE FUNCTION pg_temp.offer(p_tt uuid) RETURNS public.brand_discounts LANGUAGE sql AS $$
  SELECT d.* FROM public.brand_discounts d JOIN public.brand_discount_targets t ON t.discount_id=d.id
   WHERE d.kind='buy_x_get_y' AND t.target_id=p_tt AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.rec(p_c text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t4830_result VALUES (p_c,p_ok,p_detail) ON CONFLICT (c) DO UPDATE SET ok=EXCLUDED.ok, detail=EXCLUDED.detail $$;

-- ---------- A1: offer edited between quote/session and session/finalize ----------
DO $a1$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000001';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a1';
  v_q jsonb; v_s jsonb; v_o jsonb; v_err text; v_d public.brand_discounts;
BEGIN
  v_q := pg_temp.q(ev,tt,2,'a1@mingla.test');
  SELECT * INTO v_d FROM pg_temp.offer(tt);
  PERFORM public.issue_3872_upsert_discount('48309000-0000-4000-8000-000000000001','update',
    jsonb_build_object('id',v_d.id,'version',v_d.version,'brandId',v_d.brand_id,'buyQty',3,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tt))));
  BEGIN v_s := pg_temp.s(ev,tt,2,'a1@mingla.test',v_q->>'quoteDigest');
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'checkout_quote_changed' THEN
    PERFORM pg_temp.rec('A1a',false,format('edited offer, stale digest: err=%s session=%s',v_err,v_s)); RETURN;
  END IF;
  -- session at Buy 3 with 3 paid -> 1 free; then the host edits to Buy 1 get 5.
  v_s := pg_temp.s(ev,tt,3,'a1b@mingla.test',NULL);
  SELECT * INTO v_d FROM pg_temp.offer(tt);
  PERFORM public.issue_3872_upsert_discount('48309000-0000-4000-8000-000000000001','update',
    jsonb_build_object('id',v_d.id,'version',v_d.version,'brandId',v_d.brand_id,'buyQty',1,'getQty',5,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tt))));
  v_o := pg_temp.f(v_s);
  IF jsonb_array_length(v_o->'tickets')<>4 THEN
    PERFORM pg_temp.rec('A1b',false,format('hold snapshot not honoured: %s tickets',jsonb_array_length(v_o->'tickets'))); RETURN;
  END IF;
  PERFORM pg_temp.rec('A1',true,'stale digest refused; live hold honoured after edit');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A1',false,sqlerrm);
END $a1$;

-- ---------- A2: flag switched off mid-flow ----------
DO $a2$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000001';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a2';
  v_q jsonb; v_s jsonb; v_s2 jsonb; v_o jsonb; v_err text;
BEGIN
  v_q := pg_temp.q(ev,tt,2,'a2@mingla.test');
  v_s := pg_temp.s(ev,tt,2,'a2held@mingla.test',NULL);   -- held while on
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='buy_x_get_y_enabled';
  BEGIN v_s2 := pg_temp.s(ev,tt,2,'a2@mingla.test',v_q->>'quoteDigest');
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'checkout_quote_changed' THEN
    PERFORM pg_temp.rec('A2a',false,format('flag off, stale digest: err=%s',v_err)); RETURN;
  END IF;
  v_q := pg_temp.q(ev,tt,2,'a2@mingla.test');
  IF v_q#>'{lines,0,free}' IS NOT NULL AND v_q#>'{lines,0,free}'<>'null'::jsonb THEN
    PERFORM pg_temp.rec('A2b',false,format('flag off quote still has free: %s',v_q#>'{lines,0,free}')); RETURN;
  END IF;
  v_o := pg_temp.f(v_s);
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='buy_x_get_y_enabled';
  IF jsonb_array_length(v_o->'tickets')<>3 THEN
    PERFORM pg_temp.rec('A2c',false,format('held-before-off session minted %s',jsonb_array_length(v_o->'tickets'))); RETURN;
  END IF;
  PERFORM pg_temp.rec('A2',true,'flag off refuses stale quote, fresh quote has no free, live hold honoured');
EXCEPTION WHEN others THEN
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='buy_x_get_y_enabled';
  PERFORM pg_temp.rec('A2',false,sqlerrm);
END $a2$;
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='buy_x_get_y_enabled';

-- ---------- A3: Naira ----------
DO $a3$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000003';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a3';
  v_q jsonb; v_s jsonb; v_o jsonb; v_ord uuid;
BEGIN
  v_q := pg_temp.q(ev,tt,2,'a3@mingla.test');
  IF (v_q#>>'{lines,0,free,quantity}')::int<>1 OR (v_q->>'netSubtotalCents')::int<>1000000 THEN
    PERFORM pg_temp.rec('A3',false,format('NGN quote: %s',v_q)); RETURN;
  END IF;
  v_s := pg_temp.s(ev,tt,2,'a3@mingla.test',v_q->>'quoteDigest');
  v_o := pg_temp.f(v_s);
  v_ord := (v_o->>'orderId')::uuid;
  IF (SELECT currency FROM public.orders WHERE id=v_ord)<>'NGN'
     OR (SELECT total_cents FROM public.orders WHERE id=v_ord)<>1000000
     OR (SELECT count(*) FROM public.order_line_items WHERE order_id=v_ord AND free_with_line_item_id IS NOT NULL AND total_cents=0 AND quantity=1)<>1
     OR jsonb_array_length(v_o->'tickets')<>3 THEN
    PERFORM pg_temp.rec('A3',false,format('NGN order: %s',(SELECT jsonb_agg(to_jsonb(l)) FROM public.order_line_items l WHERE order_id=v_ord))); RETURN;
  END IF;
  PERFORM pg_temp.rec('A3',true,'NGN order total 10,000.00, free line 0, 3 tickets');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A3',false,sqlerrm);
END $a3$;

-- ---------- A4: 0-price ticket ----------
DO $a4$
DECLARE
  tt constant uuid := '48309000-0000-4000-8300-0000000000a4';
  v_err text; v_f jsonb;
BEGIN
  BEGIN
    PERFORM public.issue_3872_upsert_discount('48309000-0000-4000-8000-000000000001','create',jsonb_build_object(
      'brandId','48309000-0000-4000-8100-000000000001','kind','buy_x_get_y','name','Free on free','scopeKind','items',
      'buyQty',2,'getQty',1,'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',tt))));
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_needs_paid_ticket' THEN
    PERFORM pg_temp.rec('A4',false,format('offer on 0-price ticket: %s',v_err)); RETURN;
  END IF;
  -- a priced ticket whose price is later forced to 0 earns nothing
  UPDATE public.ticket_types SET price_cents=0 WHERE id='48309000-0000-4000-8300-0000000000a7';
  v_f := public.issue_4830_free_units('48309000-0000-4000-8300-0000000000a7',4,'{}'::jsonb,now(),false,NULL);
  UPDATE public.ticket_types SET price_cents=1000 WHERE id='48309000-0000-4000-8300-0000000000a7';
  IF (v_f->>'freeQty')::int<>0 THEN
    PERFORM pg_temp.rec('A4',false,format('0-price ticket earned: %s',v_f)); RETURN;
  END IF;
  PERFORM pg_temp.rec('A4',true,'offer_needs_paid_ticket; a 0 price earns 0');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A4',false,sqlerrm);
END $a4$;

-- ---------- A5 + A6: refunds ----------
DO $a5$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000001';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a5';
  v_owner constant uuid := '48309000-0000-4000-8000-000000000001';
  v_o jsonb; v_ord uuid; v_paid uuid; v_free uuid; v_err1 text; v_err2 text; v_err3 text; v_tr uuid; v_refund uuid;
BEGIN
  v_o := pg_temp.f(pg_temp.s(ev,tt,4,'a5@mingla.test',NULL));
  v_ord := (v_o->>'orderId')::uuid;
  SELECT id INTO v_paid FROM public.order_line_items WHERE order_id=v_ord AND free_with_line_item_id IS NULL;
  SELECT id INTO v_free FROM public.order_line_items WHERE order_id=v_ord AND free_with_line_item_id IS NOT NULL;
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated')::text,true);
  BEGIN PERFORM public.refund_preview(v_ord,jsonb_build_array(jsonb_build_object('order_line_item_id',v_free,'quantity',1)));
  EXCEPTION WHEN others THEN v_err1 := sqlerrm; END;
  BEGIN PERFORM public.biz_refund_order(v_ord,jsonb_build_array(jsonb_build_object('order_line_item_id',v_free,'quantity',1)),'Tester refund of a free line','issue4830-tester-a5');
  EXCEPTION WHEN others THEN v_err2 := sqlerrm; END;
  DECLARE v_door jsonb; v_dord uuid; v_dfree uuid; BEGIN
    v_door := public.biz_door_sale_record(ev,'48309000-0000-4000-8250-000000000001'::uuid,
      jsonb_build_array(jsonb_build_object('ticket_type_id',tt,'quantity',2)),'cash',NULL,NULL,NULL,NULL,'48309000-0000-4000-8500-000000000001');
    v_dord := (v_door->>'orderId')::uuid;
    SELECT id INTO v_dfree FROM public.order_line_items WHERE order_id=v_dord AND free_with_line_item_id IS NOT NULL;
    IF v_dfree IS NULL THEN v_err3 := 'door sale has no free line'; ELSE
      BEGIN PERFORM public.issue_4830_door_refund_quote(v_dord,jsonb_build_array(jsonb_build_object('order_line_item_id',v_dfree,'quantity',1)));
      EXCEPTION WHEN others THEN v_err3 := sqlerrm; END;
    END IF;
  END;
  IF v_err1 IS DISTINCT FROM 'free_line_not_refundable' OR v_err2 IS DISTINCT FROM 'free_line_not_refundable'
     OR v_err3 IS DISTINCT FROM 'free_line_not_refundable' THEN
    PERFORM pg_temp.rec('A5',false,format('free line refund: preview=%s order=%s door=%s',v_err1,v_err2,v_err3));
  ELSE
    PERFORM pg_temp.rec('A5',true,'free line refused by preview, refund and door quote');
  END IF;

  -- A6: 4 paid + 2 free; one free claimed by a friend; refund 2 paid -> allowed 1 free.
  SELECT id INTO v_tr FROM public.tickets WHERE order_line_item_id=v_free ORDER BY created_at, id LIMIT 1;
  UPDATE public.tickets SET transfer_state='claimed', holder_user_id=v_owner WHERE id=v_tr;
  INSERT INTO public.refunds(order_id,amount_cents,currency,reason,initiated_by,status)
  VALUES (v_ord,2000,'USD','issue 4830 tester',v_owner,'pending') RETURNING id INTO v_refund;
  INSERT INTO public.refund_line_items(refund_id,order_line_item_id,ticket_type_id,quantity,amount_cents)
  VALUES (v_refund,v_paid,tt,2,2000);
  PERFORM public.biz_refund_order_commit(v_refund,'re_t4830_a6',0,'succeeded');
  IF (SELECT status FROM public.tickets WHERE id=v_tr)<>'valid'
     OR (SELECT count(*) FROM public.tickets WHERE order_line_item_id=v_free AND status='void')<>1 THEN
    PERFORM pg_temp.rec('A6',false,format('partial: %s',(SELECT jsonb_agg(jsonb_build_object('id',id,'s',status,'tr',transfer_state)) FROM public.tickets WHERE order_line_item_id=v_free)));
    RETURN;
  END IF;
  UPDATE public.tickets SET status='refunded' WHERE order_line_item_id=v_paid AND status='valid';
  IF (SELECT count(*) FROM public.tickets WHERE order_id=v_ord AND status IN ('valid','used','transferred'))<>0 THEN
    PERFORM pg_temp.rec('A6',false,'full refund left a free ticket valid'); RETURN;
  END IF;
  PERFORM pg_temp.rec('A6',true,'transferred free ticket kept on partial (untransferred first), cancelled on full');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A5/A6',false,sqlerrm);
END $a5$;

-- ---------- A7: free_total_cap exactly reached ----------
DO $a7$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000001';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a7';
  v_q jsonb;
BEGIN
  PERFORM pg_temp.f(pg_temp.s(ev,tt,2,'a7a@mingla.test',NULL));
  PERFORM pg_temp.f(pg_temp.s(ev,tt,2,'a7b@mingla.test',NULL));
  v_q := pg_temp.q(ev,tt,2,'a7c@mingla.test');
  IF (v_q#>>'{lines,0,free,quantity}')::int<>0 OR v_q#>>'{lines,0,free,reason}'<>'offer_cap'
     OR (v_q#>>'{lines,0,free,nextFreeQty}')::int<>0 OR (v_q#>>'{lines,0,free,addForNext}')::int<>0 THEN
    PERFORM pg_temp.rec('A7',false,format('3rd buyer: %s',v_q#>'{lines,0,free}')); RETURN;
  END IF;
  IF (SELECT count(*) FROM public.tickets tk JOIN public.order_line_items l ON l.id=tk.order_line_item_id
       WHERE l.free_with_line_item_id IS NOT NULL AND tk.ticket_type_id=tt)<>2 THEN
    PERFORM pg_temp.rec('A7',false,'free issued <> cap'); RETURN;
  END IF;
  PERFORM pg_temp.rec('A7',true,'cap 2 exactly reached; 3rd quote 0 free, offer_cap, no hint');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A7',false,sqlerrm);
END $a7$;

-- ---------- A8: per-date counted capacity at the boundary ----------
DO $a8$
DECLARE
  tt constant uuid := '48309000-0000-4000-8300-0000000000a8';
  d1 constant uuid := '48309000-0000-4000-8250-000000000011';
  d2 constant uuid := '48309000-0000-4000-8250-000000000012';
  v_f jsonb; v_f2 jsonb;
BEGIN
  -- capacity 3 per date; 2 paid on both dates leaves room for exactly 1 free on each.
  v_f := public.issue_4830_free_units(tt,2,'{}'::jsonb,now(),false,
    jsonb_build_object('dayQty',jsonb_build_object(d1::text,2,d2::text,2),'dayMode','all'));
  -- 3 paid on d1 only leaves 0 room there: earned 1, free 0, reason capacity.
  v_f2 := public.issue_4830_free_units(tt,3,'{}'::jsonb,now(),false,
    jsonb_build_object('dayQty',jsonb_build_object(d1::text,3,d2::text,2),'dayMode','all'));
  IF (v_f->>'freeQty')::int<>1 OR (v_f2->>'freeQty')::int<>0 OR v_f2->>'reason'<>'capacity' THEN
    PERFORM pg_temp.rec('A8',false,format('boundary: %s / %s',v_f,v_f2)); RETURN;
  END IF;
  PERFORM pg_temp.rec('A8',true,'exact room gives 1 free; one date full gives 0 (capacity)');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A8',false,sqlerrm);
END $a8$;

-- ---------- A9: uncounted free hold must not use paid capacity ----------
DO $a9$
DECLARE
  ev constant uuid := '48309000-0000-4000-8200-000000000001';
  tt constant uuid := '48309000-0000-4000-8300-0000000000a9';
  v_s jsonb; v_s2 jsonb; v_err text;
BEGIN
  -- capacity 3, free outside capacity: A holds 2 paid + 1 free (outside).
  v_s := pg_temp.s(ev,tt,2,'a9a@mingla.test',NULL);
  IF (SELECT count(*) FROM public.ticket_checkout_session_items
       WHERE checkout_session_id=(v_s->>'checkoutSessionId')::uuid AND outside_capacity)<>1 THEN
    PERFORM pg_temp.rec('A9',false,'setup: no outside-capacity free item held'); RETURN;
  END IF;
  -- 1 paid seat is left (3 - 2 paid held); the held counter agrees.
  IF public.issue_2491_derived_held(tt) <> 2 THEN
    PERFORM pg_temp.rec('A9',false,format('derived_held=%s (expected 2 paid)',public.issue_2491_derived_held(tt))); RETURN;
  END IF;
  BEGIN v_s2 := pg_temp.s(ev,tt,1,'a9b@mingla.test',NULL);
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS NOT NULL THEN
    PERFORM pg_temp.rec('A9',false,format('B buying the last paid seat was refused (%s) while 1 paid seat is left: the session-create capacity check counts held outside-capacity free units',v_err)); RETURN;
  END IF;
  PERFORM pg_temp.rec('A9',true,'last paid seat sells while a free unit is held outside capacity');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('A9',false,sqlerrm);
END $a9$;

DO $verdict$
DECLARE r record; v_bad integer := 0;
BEGIN
  FOR r IN SELECT * FROM t4830_result ORDER BY c LOOP
    RAISE NOTICE '% %: %', CASE WHEN r.ok THEN 'PASS' ELSE 'FAIL' END, r.c, r.detail;
    IF NOT r.ok THEN v_bad := v_bad + 1; END IF;
  END LOOP;
  IF (SELECT count(*) FROM t4830_result) < 9 THEN
    RAISE EXCEPTION 'issue 4830 tester: only % cases recorded', (SELECT count(*) FROM t4830_result);
  END IF;
  IF v_bad > 0 THEN RAISE EXCEPTION 'issue 4830 tester: % case(s) failed', v_bad; END IF;
END $verdict$;

ROLLBACK;
