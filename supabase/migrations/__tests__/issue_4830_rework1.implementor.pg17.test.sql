-- Issue #4830 IMPLEMENTOR rework 1 (TEST FAIL F1, F3, F4 server side).
--   R1  uncounted mode, capacity 3: buyer A holds 2 paid + 1 free (outside
--       capacity) and buyer B holds the last paid seat. The finalize re-check
--       (issue_1930_ticket_session_authorized) must authorise B while A's hold
--       is live AND after A's free ticket is sold, and B must finalize: 3 paid
--       + 1 free outside capacity, never a refusal of the last paid seat.
--   R2  F3: a buy_x_get_y offer with zero targets is refused
--       (offer_needs_paid_ticket) on create and on an update that clears them.
--   R3  F4: issue_4830_event_guest_capacity gives the Guests footer numbers
--       (4 guests, 3 of 8 places used, 1 free outside capacity), order
--       managers only.
--   R4  F4: issue_4830_roster_export_free gives Free / Outside capacity per
--       roster person for an offering_guest_roster job, nothing for brand_book.
-- FAILS ON REVERT: drop the "#4830 C-3" filters from
-- issue_1930_ticket_session_authorized -> R1 fails; drop the F3 block from
-- issue_3872_upsert_discount -> R2 fails; drop either read -> R3 / R4 fail.
\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE r4830_result(c text PRIMARY KEY, ok boolean, detail text);

DO $fx$
DECLARE
  v_owner constant uuid := '48309100-0000-4000-8000-000000000001';
  v_brand constant uuid := '48309100-0000-4000-8100-000000000001';
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue4830-rework-owner@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue4830-rework-owner@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Harmattan Club rework','issue-4830-rework-brand','USD','stripe','US','US','USD',now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_4830_rework',true,true,'US','usd');
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
  INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES (v_brand,'discounts','pilot');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
  VALUES ('48309100-0000-4000-8200-000000000001',v_brand,v_owner,'Rework Night','issue-4830-rework-night','event','scheduled','public','UTC','USD');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master)
  VALUES ('48309100-0000-4000-8250-000000000001','48309100-0000-4000-8200-000000000001',now()+interval '1 day',now()+interval '1 day 3 hours','UTC',true);
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES ('48309100-0000-4000-8300-0000000000b1','48309100-0000-4000-8200-000000000001','Uncounted',1000,'USD',false,3,false,1,10,true,true),
         ('48309100-0000-4000-8300-0000000000b2','48309100-0000-4000-8200-000000000001','No offer',1000,'USD',false,5,false,1,10,true,true);
  PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
    'brandId',v_brand,'kind','buy_x_get_y','name','Buy 2, get 1 free','scopeKind','items',
    'buyQty',2,'getQty',1,'freeCountsTowardCapacity',false,
    'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type','targetId','48309100-0000-4000-8300-0000000000b1'))));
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
    'issue4830-rework-'||md5(p_email||p_qty||clock_timestamp()::text),now()+interval '15 minutes',0,'auto',NULL,NULL,NULL,NULL,NULL,p_digest) $$;
CREATE FUNCTION pg_temp.f(p_s jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.issue_1930_ticket_checkout_finalize_base((p_s->>'checkoutSessionId')::uuid,
    'pi_r4830_'||md5(p_s->>'checkoutSessionId'),'ch_r4830_'||md5(p_s->>'checkoutSessionId'),'card',
    'issue4830-test-pepper-0123456789abcdef0123456789',NULL,NULL,false) $$;
CREATE FUNCTION pg_temp.offer(p_tt uuid) RETURNS public.brand_discounts LANGUAGE sql AS $$
  SELECT d.* FROM public.brand_discounts d JOIN public.brand_discount_targets t ON t.discount_id=d.id
   WHERE d.kind='buy_x_get_y' AND t.target_id=p_tt AND d.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.rec(p_c text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r4830_result VALUES (p_c,p_ok,p_detail) ON CONFLICT (c) DO UPDATE SET ok=EXCLUDED.ok, detail=EXCLUDED.detail $$;


-- ---------- R1: finalize re-check never counts outside-capacity free units ----------
DO $r1$
DECLARE
  ev constant uuid := '48309100-0000-4000-8200-000000000001';
  tt constant uuid := '48309100-0000-4000-8300-0000000000b1';
  v_a jsonb; v_b jsonb; v_err text;
BEGIN
  v_a := pg_temp.s(ev,tt,2,'r1a@mingla.test',NULL);
  IF (SELECT count(*) FROM public.ticket_checkout_session_items
       WHERE checkout_session_id=(v_a->>'checkoutSessionId')::uuid AND outside_capacity)<>1 THEN
    PERFORM pg_temp.rec('R1',false,'setup: A holds no outside-capacity free item'); RETURN;
  END IF;
  v_b := pg_temp.s(ev,tt,1,'r1b@mingla.test',NULL);
  IF NOT public.issue_1930_ticket_session_authorized((v_b->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('R1',false,'B (last paid seat) not authorised while A holds a free unit outside capacity'); RETURN;
  END IF;
  IF NOT public.issue_1930_ticket_session_authorized((v_a->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('R1',false,'A not authorised: its own outside-capacity free item was checked against capacity'); RETURN;
  END IF;
  PERFORM pg_temp.f(v_a);
  IF (SELECT count(*) FROM public.tickets WHERE ticket_type_id=tt AND outside_capacity AND status='valid')<>1 THEN
    PERFORM pg_temp.rec('R1',false,'setup: A did not mint one free ticket outside capacity'); RETURN;
  END IF;
  IF NOT public.issue_1930_ticket_session_authorized((v_b->>'checkoutSessionId')::uuid, ev) THEN
    PERFORM pg_temp.rec('R1',false,'B not authorised after A''s free ticket (outside capacity) was sold'); RETURN;
  END IF;
  BEGIN PERFORM pg_temp.f(v_b); EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS NOT NULL OR (SELECT count(*) FROM public.tickets WHERE ticket_type_id=tt AND status='valid')<>4 THEN
    PERFORM pg_temp.rec('R1',false,format('B finalize: err=%s, valid tickets=%s (expected 4)',v_err,
      (SELECT count(*) FROM public.tickets WHERE ticket_type_id=tt AND status='valid'))); RETURN;
  END IF;
  PERFORM pg_temp.rec('R1',true,'last paid seat authorised and finalized: 3 paid + 1 free outside capacity');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('R1',false,sqlerrm);
END $r1$;

-- ---------- R2: an offer with zero targets is refused ----------
DO $r2$
DECLARE
  v_owner constant uuid := '48309100-0000-4000-8000-000000000001';
  v_brand constant uuid := '48309100-0000-4000-8100-000000000001';
  v_err text; v_d public.brand_discounts;
BEGIN
  BEGIN
    PERFORM public.issue_3872_upsert_discount(v_owner,'create',jsonb_build_object(
      'brandId',v_brand,'kind','buy_x_get_y','name','No target','scopeKind','items','buyQty',2,'getQty',1));
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_needs_paid_ticket' THEN
    PERFORM pg_temp.rec('R2',false,format('create without targets: %s',COALESCE(v_err,'saved'))); RETURN;
  END IF;
  v_err := NULL;
  SELECT * INTO v_d FROM pg_temp.offer('48309100-0000-4000-8300-0000000000b1');
  BEGIN
    PERFORM public.issue_3872_upsert_discount(v_owner,'update',jsonb_build_object(
      'id',v_d.id,'version',v_d.version,'brandId',v_brand,'targets','[]'::jsonb));
  EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'offer_needs_paid_ticket' THEN
    PERFORM pg_temp.rec('R2',false,format('update clearing targets: %s',COALESCE(v_err,'saved'))); RETURN;
  END IF;
  IF (SELECT count(*) FROM public.brand_discount_targets WHERE discount_id=v_d.id)<>1 THEN
    PERFORM pg_temp.rec('R2',false,'the refused update still removed the target'); RETURN;
  END IF;
  PERFORM pg_temp.rec('R2',true,'zero targets refused on create and update; the target is kept');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('R2',false,sqlerrm);
END $r2$;

-- ---------- R3: Guests footer numbers ----------
DO $r3$
DECLARE
  ev constant uuid := '48309100-0000-4000-8200-000000000001';
  v jsonb; v_err text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','48309100-0000-4000-8000-000000000001',true);
  v := public.issue_4830_event_guest_capacity(ev);
  IF (v->>'guests')::int<>4 OR (v->>'places_used')::int<>3 OR (v->>'places_total')::int<>8
     OR (v->>'free_outside_capacity')::int<>1 OR (v->>'free_total')::int<>1 THEN
    PERFORM pg_temp.rec('R3',false,format('footer read: %s',v)); RETURN;
  END IF;
  UPDATE public.ticket_types SET is_unlimited=true, quantity_total=NULL WHERE id='48309100-0000-4000-8300-0000000000b2';
  v := public.issue_4830_event_guest_capacity(ev);
  IF v->'places_total' <> 'null'::jsonb THEN
    PERFORM pg_temp.rec('R3',false,format('unlimited ticket still gives a total: %s',v)); RETURN;
  END IF;
  PERFORM set_config('request.jwt.claim.sub','48309100-0000-4000-8000-0000000000ff',true);
  BEGIN PERFORM public.issue_4830_event_guest_capacity(ev); EXCEPTION WHEN others THEN v_err := sqlerrm; END;
  IF v_err IS DISTINCT FROM 'insufficient_permission' THEN
    PERFORM pg_temp.rec('R3',false,format('stranger: %s',COALESCE(v_err,'allowed'))); RETURN;
  END IF;
  PERFORM pg_temp.rec('R3',true,'4 guests, 3 of 8 places, 1 free outside; unlimited gives no total; stranger refused');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('R3',false,sqlerrm);
END $r3$;

-- ---------- R4: roster export Free / Outside capacity per person ----------
DO $r4$
DECLARE
  ev constant uuid := '48309100-0000-4000-8200-000000000001';
  v_brand constant uuid := '48309100-0000-4000-8100-000000000001';
  v_owner constant uuid := '48309100-0000-4000-8000-000000000001';
  v_pa uuid; v_pb uuid; v_job uuid; v_book uuid; v jsonb;
BEGIN
  INSERT INTO public.brand_people(brand_id,display_name) VALUES (v_brand,'Rework A') RETURNING id INTO v_pa;
  INSERT INTO public.brand_people(brand_id,display_name) VALUES (v_brand,'Rework B') RETURNING id INTO v_pb;
  INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,source_occurred_at)
  SELECT v_brand, CASE WHEN o.buyer_email='r1a@mingla.test' THEN v_pa ELSE v_pb END,'order',o.id,'manual_resolution',now()
    FROM public.orders o WHERE o.event_id=ev
     AND NOT EXISTS (SELECT 1 FROM public.brand_person_source_links l
                      WHERE l.source_kind='order' AND l.source_id=o.id AND l.detached_at IS NULL);
  INSERT INTO public.brand_people_export_jobs(brand_id,export_kind,scope_id,filter_json,filter_hash,client_request_id,requested_by)
  VALUES (v_brand,'offering_guest_roster',ev,'{}'::jsonb,'h',gen_random_uuid(),v_owner) RETURNING id INTO v_job;
  INSERT INTO public.brand_people_export_jobs(brand_id,export_kind,scope_id,filter_json,filter_hash,client_request_id,requested_by)
  VALUES (v_brand,'brand_book',NULL,'{}'::jsonb,'h',gen_random_uuid(),v_owner) RETURNING id INTO v_book;
  v := public.issue_4830_roster_export_free(v_job);
  -- A's order holds the one free ticket (outside capacity); B has none.
  IF (SELECT sum((value->>'free')::int) FROM jsonb_each(v))<>1
     OR (SELECT sum((value->>'outside_capacity')::int) FROM jsonb_each(v))<>1
     OR NOT EXISTS (SELECT 1 FROM public.brand_person_source_links l JOIN public.orders o ON o.id=l.source_id
                     WHERE l.source_kind='order' AND o.buyer_email='r1a@mingla.test'
                       AND v ? l.brand_person_id::text) THEN
    PERFORM pg_temp.rec('R4',false,format('roster free map: %s',v)); RETURN;
  END IF;
  IF public.issue_4830_roster_export_free(v_book) <> '{}'::jsonb THEN
    PERFORM pg_temp.rec('R4',false,'brand_book job got free columns'); RETURN;
  END IF;
  IF has_function_privilege('authenticated','public.issue_4830_roster_export_free(uuid)','EXECUTE') THEN
    PERFORM pg_temp.rec('R4',false,'authenticated can execute the service read'); RETURN;
  END IF;
  PERFORM pg_temp.rec('R4',true,'roster person with the free ticket gets Free 1 / Outside capacity 1; brand_book none; service only');
EXCEPTION WHEN others THEN PERFORM pg_temp.rec('R4',false,sqlerrm);
END $r4$;

DO $verdict$
DECLARE r record; v_bad integer := 0;
BEGIN
  FOR r IN SELECT * FROM r4830_result ORDER BY c LOOP
    RAISE NOTICE '% %: %', CASE WHEN r.ok THEN 'PASS' ELSE 'FAIL' END, r.c, r.detail;
    IF NOT r.ok THEN v_bad := v_bad + 1; END IF;
  END LOOP;
  IF (SELECT count(*) FROM r4830_result) < 4 THEN
    RAISE EXCEPTION 'issue 4830 rework: only % cases recorded', (SELECT count(*) FROM r4830_result);
  END IF;
  IF v_bad > 0 THEN RAISE EXCEPTION 'issue 4830 rework: % case(s) failed', v_bad; END IF;
END $verdict$;

ROLLBACK;
