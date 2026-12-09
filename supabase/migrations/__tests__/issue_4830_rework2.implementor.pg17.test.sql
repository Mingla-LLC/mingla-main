-- Issue #4830 IMPLEMENTOR rework 2 (conductor REVIEW of rework 1, P1).
-- Counted mode: the pre-payment / finalize re-check
-- (issue_1930_ticket_session_authorized) sums a session's in-capacity units
-- per ticket (paid plus counted free). Each case: a session holds 2 paid + 1
-- free while 3 places are left; its hold lapses, another buyer takes 1 place,
-- and the hold is live again with only 2 places left.
--   W1  block offer: the re-check refuses the session.
--   W2  allow_paid offer: the re-check passes; finalize issues the 2 paid
--       tickets, no free ticket, and records free_shortfall 1 on the paid line.
--   W3  outside-capacity offer: unchanged; authorised, 2 paid + 1 free minted.
-- MINGLA-INVARIANT: I-4830-COUNTED-SESSION-SUM | issue #4830 | The pre-payment and finalize re-check sums a session's in-capacity units per ticket (and per night) — paid plus counted free — before comparing with the places left; allow_paid free units are cut at finalize with free_shortfall, block free units refuse the sale; gate: issue_4830_rework2.implementor.pg17.test.sql W1-W3.
-- FAILS ON REVERT: restore the per-line "+ i.quantity" in
-- issue_1930_ticket_session_authorized -> W1 fails (authorised); drop the
-- "#4830 rework 2" trim from issue_4830_finalize_order_lines -> W2 fails
-- (3 tickets for 2 places).
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE r4830_result(c text PRIMARY KEY, ok boolean, detail text);

DO $fx$
DECLARE
  v_owner constant uuid := '48309200-0000-4000-8000-000000000001';
  v_brand constant uuid := '48309200-0000-4000-8100-000000000001';
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-rework2-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-rework2-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club rework2','issue-4830-rework2-brand','USD','stripe','US','US','USD',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_rework2',true,true,'US','usd');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES ('48309200-0000-4000-8200-000000000001',v_brand,v_owner,'Rework Two Night','issue-4830-rework2-night','event','scheduled','public','UTC','USD');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES ('48309200-0000-4000-8250-000000000001','48309200-0000-4000-8200-000000000001',now()+interval '1 day',now()+interval '1 day 3 hours','UTC',true);
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES ('48309200-0000-4000-8300-0000000000c1','48309200-0000-4000-8200-000000000001','Counted block',1000,'USD',false,3,false,1,10,true,true),
         ('48309200-0000-4000-8300-0000000000c2','48309200-0000-4000-8200-000000000001','Counted allow paid',1000,'USD',false,3,false,1,10,true,true),
         ('48309200-0000-4000-8300-0000000000c3','48309200-0000-4000-8200-000000000001','Outside capacity',1000,'USD',false,3,false,1,10,true,true);
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free (block)','scopeKind','items',
    'buyQty',2,'getQty',1,'freeCountsTowardCapacity',true,'nearFullBehaviour','block',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309200-0000-4000-8300-0000000000c1'))));
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free (allow paid)','scopeKind','items',
    'buyQty',2,'getQty',1,'freeCountsTowardCapacity',true,'nearFullBehaviour','allow_paid',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309200-0000-4000-8300-0000000000c2'))));
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free (outside)','scopeKind','items',
    'buyQty',2,'getQty',1,'freeCountsTowardCapacity',false,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309200-0000-4000-8300-0000000000c3'))));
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
    'issue4830-rework2-'||md5(p_email||p_qty||clock_timestamp()::text),now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,p_digest) $$;
CREATE FUNCTION pg_temp.f(p_s jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_1930_ticket_checkout_finalize_base((p_s->>'checkoutSessionId')::uuid,
    'pi_w4830_'||md5(p_s->>'checkoutSessionId'),'ch_w4830_'||md5(p_s->>'checkoutSessionId'),'card',
    'issue4830-test-pepper-0123456789abcdef0123456789',NULL,NULL,false) $$;
CREATE FUNCTION pg_temp.offer(p_tt uuid) RETURNS public.brand_discounts LANGUAGE sql AS $$
  SELECT d.* FROM public.brand_discounts d JOIN public.brand_discount_targets t ON t.discount_id=d.id
   WHERE d.kind='buy_x_get_y' AND t.target_id=p_tt AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.rec(p_c text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r4830_result VALUES (p_c,p_ok,p_detail) ON CONFLICT (c) DO UPDATE SET ok=EXCLUDED.ok, detail=EXCLUDED.detail $$;



-- shared: hold 2 paid (+1 free) on a ticket with 3 places, then leave 2.
CREATE FUNCTION pg_temp.hold(p_tt uuid, p_email text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.s('48309200-0000-4000-8200-000000000001',p_tt,2,p_email,NULL);
  IF (SELECT count(*) FROM public.ticket_checkout_session_items
       WHERE checkout_session_id=(v->>'checkoutSessionId')::uuid AND free_with_item_id IS NOT NULL)<>1 THEN
    RAISE EXCEPTION 'setup: session holds no free item';
  END IF;
  -- A's hold lapses, another buyer takes 1 place, A's hold is back in time:
  -- A still holds 2 paid + 1 free, and only 2 places remain.
  UPDATE public.ticket_checkout_sessions SET expires_at=now()-interval '1 second'
   WHERE id=(v->>'checkoutSessionId')::uuid;
  PERFORM pg_temp.f(pg_temp.s('48309200-0000-4000-8200-000000000001',p_tt,1,'other-'||p_email,NULL));
  IF (SELECT count(*) FROM public.tickets WHERE ticket_type_id=p_tt AND status='valid')<>1 THEN
    RAISE EXCEPTION 'setup: the other buyer did not take 1 place';
  END IF;
  UPDATE public.ticket_checkout_sessions SET expires_at=now()+interval '15 minutes'
   WHERE id=(v->>'checkoutSessionId')::uuid;
  IF (SELECT revoked_at FROM public.ticket_checkout_sessions WHERE id=(v->>'checkoutSessionId')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'setup: A''s session was revoked';
  END IF;
  RETURN v;
END $$;

-- ---------- W1: block -> refused ----------
DO $w1$
DECLARE
  ev constant uuid := '48309200-0000-4000-8200-000000000001';
  tt constant uuid := '48309200-0000-4000-8300-0000000000c1';
  v jsonb;
BEGIN
  v := pg_temp.hold(tt,'w1@mingla.test');
  IF public.issue_1930_ticket_session_authorized((v->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('W1',false,'2 paid + 1 counted free (block) authorised with 2 places left'); RETURN;
  END IF;
  PERFORM pg_temp.rec('W1',true,'block: 2 paid + 1 counted free refused with 2 places left');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('W1',false,sqlerrm);
END $w1$;

-- ---------- W2: allow_paid -> paid issued, free shortfall recorded ----------
DO $w2$
DECLARE
  ev constant uuid := '48309200-0000-4000-8200-000000000001';
  tt constant uuid := '48309200-0000-4000-8300-0000000000c2';
  v jsonb; v_err text; v_n int; v_short int;
BEGIN
  v := pg_temp.hold(tt,'w2@mingla.test');
  IF NOT public.issue_1930_ticket_session_authorized((v->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('W2',false,'allow_paid: the paid tickets were refused'); RETURN;
  END IF;
  BEGIN PERFORM pg_temp.f(v); EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  SELECT count(*) INTO v_n FROM public.tickets WHERE ticket_type_id=tt AND status='valid';
  SELECT free_shortfall INTO v_short FROM public.order_line_items
   WHERE ticket_type_id=tt AND free_with_line_item_id IS NULL AND quantity=2;
  IF v_err IS NOT NULL OR v_n<>3 OR v_short IS DISTINCT FROM 1 THEN
    PERFORM pg_temp.rec('W2',false,format('finalize: err=%s, valid tickets=%s (expected 3: 1 other + 2 paid), free_shortfall=%s (expected 1)',
      v_err,v_n,v_short)); RETURN;
  END IF;
  PERFORM pg_temp.rec('W2',true,'allow_paid: 2 paid issued, free ticket not issued, free_shortfall 1');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('W2',false,sqlerrm);
END $w2$;

-- ---------- W3: outside capacity unchanged ----------
DO $w3$
DECLARE
  ev constant uuid := '48309200-0000-4000-8200-000000000001';
  tt constant uuid := '48309200-0000-4000-8300-0000000000c3';
  v jsonb; v_err text;
BEGIN
  v := pg_temp.hold(tt,'w3@mingla.test');
  IF NOT public.issue_1930_ticket_session_authorized((v->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('W3',false,'outside capacity: 2 paid + 1 free outside refused with 2 places left'); RETURN;
  END IF;
  BEGIN PERFORM pg_temp.f(v); EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS NOT NULL
     OR (SELECT count(*) FROM public.tickets WHERE ticket_type_id=tt AND status='valid' AND NOT outside_capacity)<>3
     OR (SELECT count(*) FROM public.tickets WHERE ticket_type_id=tt AND status='valid' AND outside_capacity)<>1 THEN
    PERFORM pg_temp.rec('W3',false,format('outside capacity finalize: err=%s',v_err)); RETURN;
  END IF;
  PERFORM pg_temp.rec('W3',true,'outside capacity: 2 paid + 1 free outside minted');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('W3',false,sqlerrm);
END $w3$;

DO $verdict$
DECLARE r record; v_bad integer := 0;
BEGIN
  FOR r IN SELECT * FROM r4830_result ORDER BY c LOOP
    RAISE NOTICE '% %: %', CASE WHEN r.ok THEN 'PASS' ELSE 'FAIL' END, r.c, r.detail;
    IF NOT r.ok THEN v_bad := v_bad + 1; END IF;
  END LOOP;
  IF (SELECT count(*) FROM r4830_result) < 3 THEN
    RAISE EXCEPTION 'issue 4830 rework 2: only % cases recorded', (SELECT count(*) FROM r4830_result);
  END IF;
  IF v_bad > 0 THEN RAISE EXCEPTION 'issue 4830 rework 2: % case(s) failed', v_bad; END IF;
END $verdict$;

ROLLBACK;
