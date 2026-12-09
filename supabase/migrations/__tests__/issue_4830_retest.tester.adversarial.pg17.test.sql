-- Issue #4830 TESTER retest (adversarial, after rework 1 and rework 2).
-- Attacks angles the implementor suites do not drive:
--   B1  counted mode, block offer: the pre-payment re-check at every number of
--       places left (0..4) for a session holding 2 paid + 1 free. Authorised
--       only when 3 places remain; finalize never oversells.
--   B2  counted mode, allow_paid offer: the same sweep. Authorised from 2
--       places; finalize issues min(1, left-2) free and records the gap as
--       free_shortfall; never oversells.
--   B3  counted mode, allow_paid, whole run, partial trim: Buy 1 get 2 with
--       3 places left for 1 paid + 2 free keeps exactly 2-1=... (1 paid, 2
--       free earned, room for 1 free after the paid) -> 1 free, shortfall 1.
--   B4  counted mode, allow_paid, PER NIGHT (multi-night ticket), one night
--       nearly full: Buy 1 get 2, 1 paid + 2 free, the full night has room
--       for 1 free only. Records what finalize does (reported, see header of
--       the QA comment): the quote's rule (spec step 4) caps by room, so the
--       expected result is 1 free, shortfall 1. The per-night branch drops the
--       whole item. This case is INFORMATIONAL (recorded, not failing) because
--       the spec leaves per-night partial trims to the conductor.
--   B5  rework 1 class (F1) on a comp: a held free unit outside capacity must
--       not stop the host comping the last paid place.
-- Each case records PASS/FAIL/INFO in a temp table; the last block raises on FAIL.
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE t4830r_result(c text PRIMARY KEY, ok boolean, detail text);

DO $fx$
DECLARE
  v_owner constant uuid := '48309300-0000-4000-8000-000000000001';
  v_brand constant uuid := '48309300-0000-4000-8100-000000000001';
  v_ev constant uuid := '48309300-0000-4000-8200-000000000001';
  v_ev2 constant uuid := '48309300-0000-4000-8200-000000000002';
  v_beh text; v_r int; v_id uuid;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-retest-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-retest-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club retest','issue-4830-retest-brand','USD','stripe','US','US','USD',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_retest',true,true,'US','usd');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES (v_ev,v_brand,v_owner,'Retest Night','issue-4830-retest-night','event','scheduled','public','UTC','USD'),
         (v_ev2,v_brand,v_owner,'Retest Two Nights','issue-4830-retest-two','event','scheduled','public','UTC','USD');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES ('48309300-0000-4000-8250-000000000001',v_ev,now()+interval '1 day',now()+interval '1 day 3 hours','UTC',true);
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES ('48309300-0000-4000-8250-000000000011',v_ev2,now()+interval '1 day',now()+interval '1 day 2 hours','UTC',true,'k1'),
         ('48309300-0000-4000-8250-000000000012',v_ev2,now()+interval '2 days',now()+interval '2 days 2 hours','UTC',false,'k2');
  -- B1/B2: one ticket (capacity 4) per behaviour and per places-left value.
  FOREACH v_beh IN ARRAY ARRAY['block','allow_paid'] LOOP
    FOR v_r IN 0..4 LOOP
      v_id := ('48309300-0000-4000-83'||CASE WHEN v_beh='block' THEN '01' ELSE '02' END||'-00000000000'||v_r)::uuid;
      INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
        min_purchase_qty,max_purchase_qty,available_online,available_in_person)
      VALUES (v_id,v_ev,v_beh||' left '||v_r,1000,'USD',false,4,false,1,10,true,true);
      PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
        'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
        'buyQty',2,'getQty',1,'freeCountsTowardCapacity',true,'nearFullBehaviour',v_beh,
        'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId',v_id))));
    END LOOP;
  END LOOP;
  -- B3: whole run, Buy 1 get 2, allow_paid, capacity 5.
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES ('48309300-0000-4000-8303-000000000001',v_ev,'Partial trim',1000,'USD',false,5,false,1,10,true,true),
         ('48309300-0000-4000-8304-000000000001',v_ev2,'Two nights partial',1000,'USD',false,5,false,1,10,true,true),
         ('48309300-0000-4000-8305-000000000001',v_ev,'Comp outside',1000,'USD',false,3,false,1,10,true,true);
  UPDATE public.ticket_types SET valid_occurrence_keys=ARRAY['k1','k2'] WHERE id='48309300-0000-4000-8304-000000000001';
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 1, get 2 free','scopeKind','items',
    'buyQty',1,'getQty',2,'freeCountsTowardCapacity',true,'nearFullBehaviour','allow_paid',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309300-0000-4000-8303-000000000001'))));
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 1, get 2 free (nights)','scopeKind','items',
    'buyQty',1,'getQty',2,'freeCountsTowardCapacity',true,'nearFullBehaviour','allow_paid',
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309300-0000-4000-8304-000000000001'))));
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free (outside)','scopeKind','items',
    'buyQty',2,'getQty',1,'freeCountsTowardCapacity',false,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309300-0000-4000-8305-000000000001'))));
END;
$fx$;

-- helpers (dropped by the ROLLBACK)
CREATE FUNCTION pg_temp.s(p_event uuid, p_tt uuid, p_qty int, p_email text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.biz_ticket_checkout_create_session(p_event,NULL,'Retest Buyer',p_email,
    '+1555557'||lpad((abs(hashtext(p_email))%10000)::text,4,'0'),false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',p_tt,'quantity',p_qty)),
    'issue4830-retest-'||md5(p_email||p_qty||clock_timestamp()::text),now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,NULL) $$;
CREATE FUNCTION pg_temp.sd(p_event uuid, p_tt uuid, p_qty int, p_email text, p_dates uuid[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.biz_ticket_checkout_create_session(p_event,NULL,'Retest Buyer',p_email,
    '+1555558'||lpad((abs(hashtext(p_email))%10000)::text,4,'0'),false,
    jsonb_build_array(jsonb_build_object('ticketTypeId',p_tt,'quantity',p_qty)),
    'issue4830-retest-'||md5(p_email||p_qty||clock_timestamp()::text),now()+interval '15 minutes',0,'auto',p_dates,NULL,NULL,NULL,NULL,NULL) $$;
CREATE FUNCTION pg_temp.f(p_s jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_1930_ticket_checkout_finalize_base((p_s->>'checkoutSessionId')::uuid,
    'pi_r4830_'||md5(p_s->>'checkoutSessionId'),'ch_r4830_'||md5(p_s->>'checkoutSessionId'),'card',
    'issue4830-test-pepper-0123456789abcdef0123456789',NULL,NULL,false) $$;
CREATE FUNCTION pg_temp.rec(p_c text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t4830r_result VALUES (p_c,p_ok,p_detail) ON CONFLICT (c) DO UPDATE SET ok=EXCLUDED.ok, detail=EXCLUDED.detail $$;
CREATE FUNCTION pg_temp.sid(p jsonb) RETURNS uuid LANGUAGE sql AS $$ SELECT (p->>'checkoutSessionId')::uuid $$;
CREATE FUNCTION pg_temp.lapse(p jsonb) RETURNS void LANGUAGE sql AS $$
  UPDATE public.ticket_checkout_sessions SET expires_at=now()-interval '1 second' WHERE id=pg_temp.sid(p) $$;
CREATE FUNCTION pg_temp.rearm(p jsonb) RETURNS void LANGUAGE sql AS $$
  UPDATE public.ticket_checkout_sessions SET expires_at=now()+interval '15 minutes' WHERE id=pg_temp.sid(p) $$;
CREATE FUNCTION pg_temp.free_held(p jsonb) RETURNS int LANGUAGE sql AS $$
  SELECT COALESCE(sum(quantity),0)::int FROM public.ticket_checkout_session_items
   WHERE checkout_session_id=pg_temp.sid(p) AND free_with_item_id IS NOT NULL $$;

-- ---------- B1 / B2: the combined re-check at every places-left value ----------
DO $b12$
DECLARE
  ev constant uuid := '48309300-0000-4000-8200-000000000001';
  v_beh text; v_r int; tt uuid; v jsonb; v_auth boolean; v_err text; v_valid int; v_free int; v_short int;
  v_case text; v_exp_auth boolean; v_exp_free int; v_k int;
BEGIN
  FOREACH v_beh IN ARRAY ARRAY['block','allow_paid'] LOOP
    FOR v_r IN 0..4 LOOP
      v_case := CASE WHEN v_beh='block' THEN 'B1' ELSE 'B2' END||'.left'||v_r;
      BEGIN
        tt := ('48309300-0000-4000-83'||CASE WHEN v_beh='block' THEN '01' ELSE '02' END||'-00000000000'||v_r)::uuid;
        v := pg_temp.s(ev,tt,2,'a-'||v_case||'@mingla.test');
        IF pg_temp.free_held(v)<>1 THEN RAISE EXCEPTION 'setup: A holds % free', pg_temp.free_held(v); END IF;
        PERFORM pg_temp.lapse(v);
        FOR v_k IN 1..(4-v_r) LOOP
          PERFORM pg_temp.f(pg_temp.s(ev,tt,1,'o'||v_k||'-'||v_case||'@mingla.test'));
        END LOOP;
        PERFORM pg_temp.rearm(v);
        v_auth := public.issue_1930_ticket_session_authorized(pg_temp.sid(v), ev);
        v_exp_auth := CASE WHEN v_beh='block' THEN v_r>=3 ELSE v_r>=2 END;
        v_exp_free := CASE WHEN v_beh='block' THEN 1 ELSE LEAST(1,GREATEST(v_r-2,0)) END;
        IF v_auth IS DISTINCT FROM v_exp_auth THEN
          PERFORM pg_temp.rec(v_case,false,format('re-check authorised=%s, expected %s (places left %s)',v_auth,v_exp_auth,v_r));
          CONTINUE;
        END IF;
        IF v_auth THEN
          v_err := NULL;
          BEGIN PERFORM pg_temp.f(v); EXCEPTION WHEN others THEN v_err := sqlerrm; END;
          SELECT count(*) INTO v_valid FROM public.tickets WHERE ticket_type_id=tt AND status='valid' AND NOT outside_capacity;
          SELECT COALESCE(sum(quantity),0) INTO v_free FROM public.order_line_items
           WHERE ticket_type_id=tt AND free_with_line_item_id IS NOT NULL;
          SELECT COALESCE(sum(free_shortfall),0) INTO v_short FROM public.order_line_items
           WHERE ticket_type_id=tt AND free_with_line_item_id IS NULL;
          IF v_err IS NOT NULL OR v_valid>4 OR v_free<>v_exp_free OR v_short<>(1-v_exp_free) THEN
            PERFORM pg_temp.rec(v_case,false,format('finalize err=%s in-capacity valid=%s (cap 4) free=%s (exp %s) shortfall=%s',
              v_err,v_valid,v_free,v_exp_free,v_short));
            CONTINUE;
          END IF;
          PERFORM pg_temp.rec(v_case,true,format('left %s: authorised, %s free, shortfall %s, %s/4 used',v_r,v_free,v_short,v_valid));
        ELSE
          PERFORM pg_temp.rec(v_case,true,format('left %s: refused before payment',v_r));
        END IF;
      EXCEPTION WHEN others THEN PERFORM pg_temp.rec(v_case,false,sqlerrm);
      END;
    END LOOP;
  END LOOP;
END $b12$;

-- ---------- B3: whole run, partial trim (Buy 1 get 2) ----------
DO $b3$
DECLARE
  ev constant uuid := '48309300-0000-4000-8200-000000000001';
  tt constant uuid := '48309300-0000-4000-8303-000000000001';
  v jsonb; v_free int; v_short int; v_valid int;
BEGIN
  v := pg_temp.s(ev,tt,1,'b3@mingla.test');           -- 1 paid + 2 free, 5 places
  IF pg_temp.free_held(v)<>2 THEN RAISE EXCEPTION 'setup: holds % free', pg_temp.free_held(v); END IF;
  PERFORM pg_temp.lapse(v);
  PERFORM pg_temp.f(pg_temp.s(ev,tt,1,'b3-o1@mingla.test'));  -- takes 1 paid + 2 free = 3 places
  PERFORM pg_temp.rearm(v);                                    -- 2 left: 1 paid + 1 free fit
  IF NOT public.issue_1930_ticket_session_authorized(pg_temp.sid(v), ev) THEN
    PERFORM pg_temp.rec('B3',false,'paid ticket refused with 2 places left'); RETURN;
  END IF;
  PERFORM pg_temp.f(v);
  SELECT COALESCE(sum(quantity),0) INTO v_free FROM public.order_line_items li
    JOIN public.orders o ON o.id=li.order_id
   WHERE li.ticket_type_id=tt AND li.free_with_line_item_id IS NOT NULL AND o.buyer_email='b3@mingla.test';
  SELECT COALESCE(sum(free_shortfall),0) INTO v_short FROM public.order_line_items li
    JOIN public.orders o ON o.id=li.order_id
   WHERE li.ticket_type_id=tt AND li.free_with_line_item_id IS NULL AND o.buyer_email='b3@mingla.test';
  SELECT count(*) INTO v_valid FROM public.tickets WHERE ticket_type_id=tt AND status='valid' AND NOT outside_capacity;
  IF v_free<>1 OR v_short<>1 OR v_valid<>5 THEN
    PERFORM pg_temp.rec('B3',false,format('free=%s (exp 1) shortfall=%s (exp 1) used=%s/5',v_free,v_short,v_valid)); RETURN;
  END IF;
  PERFORM pg_temp.rec('B3',true,'whole run: 1 of 2 free kept, shortfall 1, 5/5 used');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('B3',false,sqlerrm);
END $b3$;

-- ---------- B4: per night, one night nearly full (informational) ----------
DO $b4$
DECLARE
  ev constant uuid := '48309300-0000-4000-8200-000000000002';
  tt constant uuid := '48309300-0000-4000-8304-000000000001';
  d1 constant uuid := '48309300-0000-4000-8250-000000000011';
  d2 constant uuid := '48309300-0000-4000-8250-000000000012';
  v jsonb; vb jsonb; v_free int; v_short int; v_t1 int; v_t2 int; v_auth boolean; v_q jsonb;
BEGIN
  -- per_day pricing: the line holds 1 paid + 2 free per night (qty 2 + 4 over 2 nights), 5 places per night
  v := pg_temp.sd(ev,tt,1,'b4@mingla.test',ARRAY[d1,d2]);
  IF pg_temp.free_held(v) NOT IN (2,4) THEN RAISE EXCEPTION 'setup: holds % free', pg_temp.free_held(v); END IF;
  PERFORM pg_temp.lapse(v);
  -- another buyer holds 1 paid + 2 free on night 1 only (3 places that night).
  vb := pg_temp.sd(ev,tt,1,'b4-o1@mingla.test',ARRAY[d1]);
  -- what a fresh quote says in the same state while A's hold is lapsed (spec step 4 owner)
  v_q := public.issue_4830_free_units(tt,1,'{}'::jsonb,now(),false,
    jsonb_build_object('dayQty',jsonb_build_object(d1::text,1,d2::text,1),'dayMode','all'));
  PERFORM pg_temp.rearm(v);   -- night 1: 2 places left (1 paid + 1 free fit); night 2: 5 left
  v_t1 := public.issue_3313_ticket_type_occurrence_taken(tt,d1,pg_temp.sid(v));
  v_t2 := public.issue_3313_ticket_type_occurrence_taken(tt,d2,pg_temp.sid(v));
  v_auth := public.issue_1930_ticket_session_authorized(pg_temp.sid(v), ev);
  IF NOT v_auth THEN
    PERFORM pg_temp.rec('B4',false,format('paid ticket refused; taken n1=%s n2=%s',v_t1,v_t2)); RETURN;
  END IF;
  PERFORM pg_temp.f(v);
  SELECT COALESCE(sum(quantity),0) INTO v_free FROM public.order_line_items li JOIN public.orders o ON o.id=li.order_id
   WHERE li.ticket_type_id=tt AND li.free_with_line_item_id IS NOT NULL AND o.buyer_email='b4@mingla.test';
  SELECT COALESCE(sum(free_shortfall),0) INTO v_short FROM public.order_line_items li JOIN public.orders o ON o.id=li.order_id
   WHERE li.ticket_type_id=tt AND li.free_with_line_item_id IS NULL AND o.buyer_email='b4@mingla.test';
  -- INFO: ok=NULL is reported, never failing.
  INSERT INTO t4830r_result VALUES ('B4',NULL,format(
    'per night, night 1 room for 1 free (others hold %s there, %s on night 2): finalize issued %s free, shortfall %s; a fresh quote in the same state gives freeQty=%s reason=%s',
    v_t1,v_t2,v_free,v_short,v_q->>'freeQty',v_q->>'reason'));
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('B4',false,sqlerrm);
END $b4$;

-- ---------- B5: comp of the last paid place while a free unit is held outside capacity ----------
DO $b5$
DECLARE
  ev constant uuid := '48309300-0000-4000-8200-000000000001';
  tt constant uuid := '48309300-0000-4000-8305-000000000001';
  v jsonb; v_c jsonb; v_err text;
BEGIN
  v := pg_temp.s(ev,tt,2,'b5@mingla.test');   -- 2 paid + 1 free outside, capacity 3: 1 paid place left
  IF pg_temp.free_held(v)<>1 THEN RAISE EXCEPTION 'setup: holds % free', pg_temp.free_held(v); END IF;
  BEGIN
    v_c := public.biz_comp_issue('48309300-0000-4000-8000-000000000001',ev,tt,NULL,
      jsonb_build_array(jsonb_build_object('index',0,'name','Comp Guest','email','b5-comp@mingla.test')),
      'retest comp',gen_random_uuid(),'issue4830-test-pepper-0123456789abcdef0123456789');
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS NOT NULL THEN
    PERFORM pg_temp.rec('B5',false,format('comp of the last paid place refused: %s',v_err)); RETURN;
  END IF;
  PERFORM pg_temp.rec('B5',true,'comp of the last paid place issued while 1 free is held outside capacity');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('B5',false,sqlerrm);
END $b5$;

DO $verdict$
DECLARE r record; v_bad integer := 0;
BEGIN
  FOR r IN SELECT * FROM t4830r_result ORDER BY c LOOP
    RAISE NOTICE '% %: %', CASE WHEN r.ok IS NULL THEN 'INFO' WHEN r.ok THEN 'PASS' ELSE 'FAIL' END, r.c, r.detail;
    IF r.ok IS FALSE THEN v_bad := v_bad + 1; END IF;
  END LOOP;
  IF (SELECT count(*) FROM t4830r_result) < 13 THEN
    RAISE EXCEPTION 'issue 4830 retest: only % cases recorded', (SELECT count(*) FROM t4830r_result);
  END IF;
  IF v_bad > 0 THEN RAISE EXCEPTION 'issue 4830 retest: % case(s) failed', v_bad; END IF;
END $verdict$;

ROLLBACK;
