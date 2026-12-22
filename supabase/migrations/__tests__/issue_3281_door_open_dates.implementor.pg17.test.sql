-- Issue #3281 bundle 5 (#4874 review item 5): no door sale on an event whose
-- every date is cancelled. Migration
-- 20290316003281_issue_3281_door_open_dates.sql gates issue_4830_door_price,
-- the one function biz_door_sale_quote, issue_4271_door_quote_lines (pay
-- code, Tap to Pay intent) and biz_door_sale_record (cash, card reader,
-- manual, Ari) price through. Run after the full chain on PostgreSQL 17;
-- everything rolls back.
--   O1 business_cancel_event_date on every date leaves events.status
--      'scheduled' (the gap's premise).
--   O2-O4 every date cancelled, p_event_date_id NULL: quote, quote_lines and
--      record (cash, card reader, manual) raise door_event_unavailable
--      (22023); no order is written.
--   O5 quote naming a cancelled date (every date cancelled) ->
--      door_event_unavailable.
--   O6 record and quote_lines naming a cancelled date keep
--      door_event_date_invalid (existing behaviour, pinned).
--   O7 a recorded cash sale's idempotent replay still answers.
--   O8 a Tap to Pay intent priced before the last cancel still records
--      (biz_door_tap_record never calls the gated function).
--   O9 one open date beside a cancelled one: quote, quote_lines and record
--      sell (date id NULL and the open date's id).
--   O10 an open date that already ended still sells (record, date id NULL).
--   O11 an event with no date rows (legacy) still sells.
--   O12 grants: issue_4830_door_price is executable by service_role only;
--      biz_door_sale_quote by authenticated and service_role, not anon.
-- MINGLA-INVARIANT: I-3281-DOOR-OPEN-DATES | issue #3281 | A door quote, pay code or Tap to Pay intent quote, and a cash / card reader / manual door sale are refused with door_event_unavailable when the event has at least one event_dates row and none with cancelled_at IS NULL, whatever p_event_date_id says; the gate sits in issue_4830_door_price (the one function those paths price through) and never in biz_door_tap_record, which records a card already captured. Events with no date rows and open dates that have ended are unchanged; gate: issue_3281_door_open_dates.implementor.pg17.test.sql O2-O5, O9-O11.
-- FAILS-ON-REVERT: the gate removed from issue_4830_door_price -> O2, O3,
-- O4, O5; the "has at least one date row" half removed -> O11; the gate
-- also requiring end_at > now() -> O10; the gate made "any cancelled date"
-- -> O9; the gate moved into biz_door_tap_record -> O8.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.o_assert(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
END $$;

-- The error a statement raises, as 'SQLSTATE message', or NULL when it runs.
CREATE FUNCTION pg_temp.o_err(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

DO $test$
DECLARE
  v_owner constant uuid := '32815d00-0000-4000-8000-000000000001';
  v_brand constant uuid := '32815d00-0000-4000-8100-000000000001';
  eA constant uuid := '32815d00-0000-4000-8200-000000000001';  -- every date cancelled
  eM constant uuid := '32815d00-0000-4000-8200-000000000002';  -- one open, one cancelled
  eE constant uuid := '32815d00-0000-4000-8200-000000000003';  -- one open date, ended
  eL constant uuid := '32815d00-0000-4000-8200-000000000004';  -- no date rows (legacy)
  dA1 constant uuid := '32815d00-0000-4000-8250-000000000001';
  dA2 constant uuid := '32815d00-0000-4000-8250-000000000002';
  dM1 constant uuid := '32815d00-0000-4000-8250-000000000003';
  dM2 constant uuid := '32815d00-0000-4000-8250-000000000004';
  dE1 constant uuid := '32815d00-0000-4000-8250-000000000005';
  tA constant uuid := '32815d00-0000-4000-8300-000000000001';
  tM constant uuid := '32815d00-0000-4000-8300-000000000002';
  tE constant uuid := '32815d00-0000-4000-8300-000000000003';
  tL constant uuid := '32815d00-0000-4000-8300-000000000004';
  rSold constant uuid := '32815d00-0000-4000-8500-000000000001';
  v_reason constant text := 'The venue closed for the season';
  v_q jsonb; v_o jsonb; v_r jsonb; v_err text; v_orders integer;
  v_sold_order uuid; v_intent uuid; v_m text;
  v_lines_rpc text; v_lines_q text;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'issue3281-door-open-dates@mingla.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'issue3281-door-open-dates@mingla.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency,payout_hold_cutover_at)
  VALUES (v_brand,v_owner,'Door open dates test','issue-3281-door-open-dates','GBP','stripe','GB','GB','GBP',
    now()-interval '1 day');
  INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
  VALUES (v_brand,'acct_issue_3281_open_dates',true,true,'GB','gbp');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,is_multi_date)
  VALUES (eA,v_brand,v_owner,'All cancelled','issue-3281-open-dates-a','event','scheduled','public','UTC','GBP',true),
         (eM,v_brand,v_owner,'One open','issue-3281-open-dates-m','event','scheduled','public','UTC','GBP',true),
         (eE,v_brand,v_owner,'Just ended','issue-3281-open-dates-e','event','scheduled','public','UTC','GBP',false),
         (eL,v_brand,v_owner,'Legacy','issue-3281-open-dates-l','event','scheduled','public','UTC','GBP',false);
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (dA1,eA,now()-interval '1 hour',now()+interval '3 hours','UTC',true,'a1'),
         (dA2,eA,now()+interval '1 day',now()+interval '1 day 4 hours','UTC',false,'a2'),
         (dM1,eM,now()-interval '1 hour',now()+interval '3 hours','UTC',true,'m1'),
         (dM2,eM,now()+interval '1 day',now()+interval '1 day 4 hours','UTC',false,'m2'),
         (dE1,eE,now()-interval '5 hours',now()-interval '2 hours','UTC',true,'e1');
  DELETE FROM public.event_dates WHERE event_id = eL;  -- in case a trigger seeded one
  -- Capacity everywhere, so no earlier gate masks the result.
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (tA,eA,'Door',1500,'GBP',false,100,false,1,10,true,true),
         (tM,eM,'Door',1500,'GBP',false,100,false,1,10,true,true),
         (tE,eE,'Door',1500,'GBP',false,100,false,1,10,true,true),
         (tL,eL,'Door',1500,'GBP',false,100,false,1,10,true,true);
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

  -- Before any cancel: a cash sale (replayed in O7) and a Tap to Pay intent
  -- priced on the first night (recorded in O8).
  BEGIN
    v_o := public.biz_door_sale_record(eA,NULL,jsonb_build_array(jsonb_build_object('ticket_type_id',tA,'quantity',1)),
      'cash',NULL,NULL,NULL,NULL,rSold);
    v_sold_order := (v_o->>'orderId')::uuid;
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 1, 'setup cash sale before the cancel');
    v_q := public.issue_4271_door_quote_lines(eA,dA1,jsonb_build_array(jsonb_build_object('ticketTypeId',tA,'quantity',2)));
    PERFORM pg_temp.o_assert((v_q->>'subtotalCents')::int = 3000, 'setup Tap to Pay quote before the cancel: '||v_q::text);
    INSERT INTO public.door_tap_intents(brand_id,event_id,event_date_id,client_request_id,lines,currency,
      subtotal_cents,fee_cents,total_cents,application_fee_cents,stripe_account_id,created_by,stripe_payment_intent_id)
    VALUES (v_brand,eA,dA1,gen_random_uuid(),v_q->'lines','GBP',3000,120,3120,120,'acct_issue_3281_open_dates',v_owner,
      'pi_issue3281opendatesO8')
    RETURNING id INTO v_intent;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: setup raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O1: cancelling every date leaves the event scheduled ----------
  BEGIN
    PERFORM public.business_cancel_event_date(eA,dA1,v_reason,false);
    PERFORM public.business_cancel_event_date(eA,dA2,v_reason,false);
    PERFORM pg_temp.o_assert(
      (SELECT status FROM public.events WHERE id=eA) = 'scheduled'
      AND NOT EXISTS (SELECT 1 FROM public.event_dates WHERE event_id=eA AND cancelled_at IS NULL)
      AND (SELECT count(*) FROM public.event_dates WHERE event_id=eA AND status='cancelled') = 2,
      'O1 both dates cancelled by business_cancel_event_date, event still scheduled');
    SELECT count(*) INTO v_orders FROM public.orders WHERE event_id=eA;

    v_lines_rpc := format('jsonb_build_array(jsonb_build_object(%L,%L::uuid,%L,1))','ticket_type_id',tA,'quantity');
    v_lines_q := format('jsonb_build_array(jsonb_build_object(%L,%L::uuid,%L,1))','ticketTypeId',tA,'quantity');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O1 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O2: the Host's cash total, date id NULL ----------
  v_err := pg_temp.o_err(format('SELECT public.biz_door_sale_quote(%L::uuid,NULL,%s)',eA,v_lines_q));
  PERFORM pg_temp.o_assert(v_err = '22023 door_event_unavailable', 'O2 biz_door_sale_quote, every date cancelled: '||coalesce(v_err,'sold'));

  -- ---------- O3: pay code / Tap to Pay quote, date id NULL ----------
  v_err := pg_temp.o_err(format('SELECT public.issue_4271_door_quote_lines(%L::uuid,NULL,%s)',eA,v_lines_q));
  PERFORM pg_temp.o_assert(v_err = '22023 door_event_unavailable', 'O3 issue_4271_door_quote_lines, every date cancelled: '||coalesce(v_err,'sold'));

  -- ---------- O4: cash, card reader and manual sales, date id NULL ----------
  FOREACH v_m IN ARRAY ARRAY['cash','card_reader','manual'] LOOP
    v_err := pg_temp.o_err(format(
      'SELECT public.biz_door_sale_record(%L::uuid,NULL,%s,%L,NULL,NULL,NULL,NULL,gen_random_uuid())',
      eA,v_lines_rpc,v_m));
    PERFORM pg_temp.o_assert(v_err = '22023 door_event_unavailable',
      'O4 biz_door_sale_record '||v_m||', every date cancelled: '||coalesce(v_err,'sold'));
  END LOOP;

  -- ---------- O5: the cash total naming a cancelled date ----------
  v_err := pg_temp.o_err(format('SELECT public.biz_door_sale_quote(%L::uuid,%L::uuid,%s)',eA,dA2,v_lines_q));
  PERFORM pg_temp.o_assert(v_err = '22023 door_event_unavailable', 'O5 biz_door_sale_quote naming a cancelled date: '||coalesce(v_err,'sold'));

  -- ---------- O6: record and quote_lines naming a cancelled date (pinned) ----------
  v_err := pg_temp.o_err(format(
    'SELECT public.biz_door_sale_record(%L::uuid,%L::uuid,%s,%L,NULL,NULL,NULL,NULL,gen_random_uuid())',
    eA,dA1,v_lines_rpc,'cash'));
  PERFORM pg_temp.o_assert(v_err = '22023 door_event_date_invalid', 'O6 record naming a cancelled date: '||coalesce(v_err,'sold'));
  v_err := pg_temp.o_err(format('SELECT public.issue_4271_door_quote_lines(%L::uuid,%L::uuid,%s)',eA,dA1,v_lines_q));
  PERFORM pg_temp.o_assert(v_err = '22023 door_event_date_invalid', 'O6 quote_lines naming a cancelled date: '||coalesce(v_err,'sold'));

  PERFORM pg_temp.o_assert((SELECT count(*) FROM public.orders WHERE event_id=eA) = v_orders,
    'O2-O6 no order written on an event whose every date is cancelled');

  -- ---------- O7: the recorded sale's idempotent replay still answers ----------
  BEGIN
    v_o := public.biz_door_sale_record(eA,NULL,jsonb_build_array(jsonb_build_object('ticket_type_id',tA,'quantity',1)),
      'cash',NULL,NULL,NULL,NULL,rSold);
    PERFORM pg_temp.o_assert((v_o->>'replayed')::boolean AND (v_o->>'orderId')::uuid = v_sold_order
      AND jsonb_array_length(v_o->'ticketIds') = 1, 'O7 replay of a recorded sale: '||v_o::text);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O7 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O8: an intent priced before the cancel still records ----------
  BEGIN
    v_o := public.biz_door_tap_record('pi_issue3281opendatesO8','ch_issue3281opendatesO8',3120,'visa','4242');
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 2
      AND (SELECT status FROM public.door_tap_intents WHERE id=v_intent) = 'recorded'
      AND (SELECT total_cents FROM public.orders WHERE id=(v_o->>'orderId')::uuid) IS NOT NULL,
      'O8 Tap to Pay capture records after the last cancel: '||v_o::text);
    PERFORM pg_temp.o_assert(
      strpos(pg_get_functiondef('public.biz_door_tap_record(text,text,integer,text,text)'::regprocedure),
             'issue_4830_door_price') = 0,
      'O8 biz_door_tap_record does not price through the gated function');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O8 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O9: one open date beside a cancelled one sells ----------
  BEGIN
    PERFORM public.business_cancel_event_date(eM,dM2,v_reason,false);
    v_q := public.biz_door_sale_quote(eM,NULL,jsonb_build_array(jsonb_build_object('ticketTypeId',tM,'quantity',1)));
    PERFORM pg_temp.o_assert((v_q->>'totalCents')::int = 1500, 'O9 quote, one date open: '||v_q::text);
    v_q := public.issue_4271_door_quote_lines(eM,NULL,jsonb_build_array(jsonb_build_object('ticketTypeId',tM,'quantity',1)));
    PERFORM pg_temp.o_assert((v_q->>'subtotalCents')::int = 1500, 'O9 quote_lines, one date open: '||v_q::text);
    v_o := public.biz_door_sale_record(eM,NULL,jsonb_build_array(jsonb_build_object('ticket_type_id',tM,'quantity',1)),
      'cash',NULL,NULL,NULL,NULL,gen_random_uuid());
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 1, 'O9 record, date id NULL: '||v_o::text);
    v_o := public.biz_door_sale_record(eM,dM1,jsonb_build_array(jsonb_build_object('ticket_type_id',tM,'quantity',1)),
      'card_reader',NULL,NULL,NULL,NULL,gen_random_uuid());
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 1, 'O9 record, the open date: '||v_o::text);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O9 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O10: an open date that already ended still sells ----------
  BEGIN
    v_o := public.biz_door_sale_record(eE,NULL,jsonb_build_array(jsonb_build_object('ticket_type_id',tE,'quantity',1)),
      'cash',NULL,NULL,NULL,NULL,gen_random_uuid());
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 1, 'O10 record on a just-ended open date: '||v_o::text);
    v_q := public.biz_door_sale_quote(eE,NULL,jsonb_build_array(jsonb_build_object('ticketTypeId',tE,'quantity',1)));
    PERFORM pg_temp.o_assert((v_q->>'totalCents')::int = 1500, 'O10 quote on a just-ended open date: '||v_q::text);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O10 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O11: an event with no date rows still sells ----------
  BEGIN
    PERFORM pg_temp.o_assert(NOT EXISTS (SELECT 1 FROM public.event_dates WHERE event_id=eL), 'O11 fixture has no date rows');
    v_q := public.biz_door_sale_quote(eL,NULL,jsonb_build_array(jsonb_build_object('ticketTypeId',tL,'quantity',1)));
    PERFORM pg_temp.o_assert((v_q->>'totalCents')::int = 1500, 'O11 quote, no date rows: '||v_q::text);
    v_q := public.issue_4271_door_quote_lines(eL,NULL,jsonb_build_array(jsonb_build_object('ticketTypeId',tL,'quantity',1)));
    PERFORM pg_temp.o_assert((v_q->>'subtotalCents')::int = 1500, 'O11 quote_lines, no date rows: '||v_q::text);
    v_o := public.biz_door_sale_record(eL,NULL,jsonb_build_array(jsonb_build_object('ticket_type_id',tL,'quantity',1)),
      'manual',NULL,NULL,NULL,NULL,gen_random_uuid());
    PERFORM pg_temp.o_assert(jsonb_array_length(v_o->'ticketIds') = 1, 'O11 record, no date rows: '||v_o::text);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
    RAISE EXCEPTION 'FAIL: O11 raised % %', SQLSTATE, SQLERRM;
  END;

  -- ---------- O12: grants unchanged ----------
  PERFORM pg_temp.o_assert(
    has_function_privilege('service_role','public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('anon','public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)','EXECUTE')
    AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                     WHERE p.oid='public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)'::regprocedure
                       AND a.grantee = 0),
    'O12 issue_4830_door_price executable by service_role only');
  PERFORM pg_temp.o_assert(
    (SELECT prosecdef AND provolatile = 's' FROM pg_proc
      WHERE oid='public.issue_4830_door_price(uuid,jsonb,jsonb,timestamptz)'::regprocedure),
    'O12 issue_4830_door_price stays STABLE SECURITY DEFINER');
  PERFORM pg_temp.o_assert(
    has_function_privilege('authenticated','public.biz_door_sale_quote(uuid,uuid,jsonb,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.biz_door_sale_quote(uuid,uuid,jsonb,text,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.biz_door_sale_quote(uuid,uuid,jsonb,text,text)','EXECUTE'),
    'O12 biz_door_sale_quote: authenticated and service_role, not anon');

  RAISE NOTICE 'issue_3281_door_open_dates: OK';
END;
$test$;

ROLLBACK;
