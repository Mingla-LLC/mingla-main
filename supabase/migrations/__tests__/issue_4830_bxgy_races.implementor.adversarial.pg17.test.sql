-- Issue #4830 spec §2.6 adversarial cases 2, 4 and 8 with two real
-- PostgreSQL connections (dblink), committed fixtures, then cleanup.
--   R4a free-cap race, block: two buyers at once against free_total_cap=1;
--       the second waits on the offer row lock, then gets offer_free_no_room.
--   R4b free-cap race, allow_paid: the second buyer sells with 0 free.
--   R8  per-buyer cap race: the same buyer in two parallel sessions gets 1
--       free in total.
--   R2  the offer ends (host, another connection) between quote and session:
--       the waiting session sees it ended and refuses checkout_quote_changed;
--       ended between session and finalize: the live hold is honoured.
-- Proves I-FREE-CAP-NEVER-EXCEEDED (declared in issue_4830_bxgy_checkout.implementor.happy.pg17.test.sql) under real concurrency: Two concurrent session creates against free_total_cap=1 hold exactly one free unit (R4a/R4b, real connections); the offer row lock serialises them.
-- Session creates on one event are also serialised by the event row lock
-- (biz_ticket_checkout_create_session), so R4a/R4b/R8 prove the outcomes
-- under real concurrency; R2 is the case only the offer row lock serialises.
-- FAILS-ON-REVERT: drop the offer row locks (session create's C-4
-- `FOR UPDATE OF d` and issue_4830_free_units' `FOR UPDATE OF d`) -> R2
-- fails (B does not wait and sells against the ended offer); drop the held
-- sessions from issue_4830_free_units' offer-cap count -> R4a fails.
\set ON_ERROR_STOP on
\getenv issue4830_dblink_password PGPASSWORD
SET issue_4830.dblink_password TO :'issue4830_dblink_password';
CREATE EXTENSION IF NOT EXISTS dblink;

INSERT INTO auth.users(id,email) VALUES ('48305000-0000-4000-8000-000000000001','issue4830-race-owner@mingla.test');
INSERT INTO public.creator_accounts(id,email) VALUES ('48305000-0000-4000-8000-000000000001','issue4830-race-owner@mingla.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
  pricing_region,pricing_currency,payout_hold_cutover_at)
VALUES ('48305000-0000-4000-8100-000000000001','48305000-0000-4000-8000-000000000001','Lantern Room race test',
  'issue-4830-race-brand','USD','stripe','US','US','USD',now()-interval '1 day');
INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
VALUES ('48305000-0000-4000-8100-000000000001','acct_issue_4830_race',true,true,'US','usd');
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('discounts_enabled','buy_x_get_y_enabled');
INSERT INTO public.program_brand_rollouts(brand_id,program,phase) VALUES ('48305000-0000-4000-8100-000000000001','discounts','pilot');
INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
VALUES ('48305000-0000-4000-8200-000000000001','48305000-0000-4000-8100-000000000001','48305000-0000-4000-8000-000000000001',
  'Race night','issue-4830-race-night','event','scheduled','public','UTC','USD');
INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master)
VALUES ('48305000-0000-4000-8200-000000000001',now()+interval '1 day',now()+interval '1 day 2 hours','UTC',true);
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
  min_purchase_qty,max_purchase_qty,available_online,available_in_person)
SELECT ('48305000-0000-4000-8300-00000000000'||n)::uuid,'48305000-0000-4000-8200-000000000001',
  'Race tier '||n,1000,'USD',false,40,false,1,10,true,false
FROM generate_series(1,5) n;
DO $fx$
DECLARE n integer;
BEGIN
  FOR n IN 1..5 LOOP
    PERFORM public.issue_3872_upsert_discount('48305000-0000-4000-8000-000000000001','create',jsonb_build_object(
      'brandId','48305000-0000-4000-8100-000000000001','kind','buy_x_get_y','name','Buy 2, get 1 free',
      'scopeKind','items','buyQty',2,'getQty',1,
      'freeTotalCap',CASE WHEN n IN (1,2) THEN 1 END,
      'maxFreePerBuyer',CASE WHEN n=3 THEN 1 END,
      'nearFullBehaviour',CASE WHEN n=1 THEN 'block' ELSE 'allow_paid' END,
      'targets',jsonb_build_array(jsonb_build_object('targetKind','ticket_type',
        'targetId',('48305000-0000-4000-8300-00000000000'||n)::uuid))));
  END LOOP;
END
$fx$;

-- Runs one statement and returns its result, or ERR:<message>.
CREATE OR REPLACE FUNCTION public.issue_4830_race_try(p_sql text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  EXECUTE p_sql INTO v;
  RETURN v::text;
EXCEPTION WHEN others THEN
  RETURN 'ERR:'||sqlerrm;
END
$f$;

CREATE OR REPLACE FUNCTION public.issue_4830_race_session(p_tier integer, p_buyer text, p_key text, p_digest text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_4830_race_try(format(
    'SELECT public.biz_ticket_checkout_create_session(%L,NULL,%L,%L,%L,false,%L::jsonb,%L,now()+interval ''15 minutes'',0,''auto'',NULL,NULL,NULL,NULL,NULL,%L)',
    '48305000-0000-4000-8200-000000000001', 'Race buyer', p_buyer,
    '+1555555'||lpad((abs(hashtext(p_buyer))%10000)::text,4,'0'),
    jsonb_build_array(jsonb_build_object('ticketTypeId',('48305000-0000-4000-8300-00000000000'||p_tier)::uuid,'quantity',2))::text,
    p_key, p_digest));
$f$;

CREATE OR REPLACE FUNCTION public.issue_4830_race_pair(p_a text, p_b text, OUT a text, OUT b text, OUT b_waited boolean)
LANGUAGE plpgsql AS $f$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L',
    current_database(),current_user,current_setting('issue_4830.dblink_password'),
    host(inet_server_addr()),current_setting('port'));
BEGIN
  PERFORM dblink_connect('issue4830_a',v_conn);
  PERFORM dblink_connect('issue4830_b',v_conn);
  PERFORM dblink_send_query('issue4830_a',p_a);
  PERFORM pg_sleep(0.2);
  PERFORM dblink_send_query('issue4830_b',p_b);
  PERFORM pg_sleep(0.3);
  b_waited := dblink_is_busy('issue4830_b')=1;
  SELECT t.r INTO a FROM dblink_get_result('issue4830_a') AS t(r text, s text);
  PERFORM * FROM dblink_get_result('issue4830_a') AS t(r text, s text);
  SELECT t.r INTO b FROM dblink_get_result('issue4830_b') AS t(r text);
  PERFORM * FROM dblink_get_result('issue4830_b') AS t(r text);
  PERFORM dblink_disconnect('issue4830_a');
  PERFORM dblink_disconnect('issue4830_b');
END
$f$;

DO $races$
DECLARE
  v record; v_q jsonb; v_s jsonb; v_o jsonb;
  v_held integer;
BEGIN
  -- ---------- R4a: free-cap race, block ----------
  SELECT * INTO v FROM public.issue_4830_race_pair(
    $q$SELECT public.issue_4830_race_session(1,'race-a@mingla.test','issue4830-r4a-a'),(pg_sleep(1.5))::text$q$,
    $q$SELECT public.issue_4830_race_session(1,'race-b@mingla.test','issue4830-r4a-b')$q$);
  SELECT COALESCE(sum(i.quantity),0) INTO v_held FROM public.ticket_checkout_session_items i
    JOIN public.ticket_checkout_sessions s ON s.id=i.checkout_session_id
   WHERE i.free_with_item_id IS NOT NULL AND s.event_id='48305000-0000-4000-8200-000000000001'
     AND i.ticket_type_id='48305000-0000-4000-8300-000000000001';
  IF NOT v.b_waited OR v.a LIKE 'ERR:%' OR (v.a::jsonb#>>'{freeItems,0,quantity}')::int<>1
     OR v.b<>'ERR:offer_free_no_room' OR v_held<>1 THEN
    RAISE EXCEPTION 'R4a cap race (block): waited % A % B % held %',v.b_waited,v.a,v.b,v_held;
  END IF;

  -- ---------- R4b: free-cap race, allow_paid ----------
  SELECT * INTO v FROM public.issue_4830_race_pair(
    $q$SELECT public.issue_4830_race_session(2,'race-a@mingla.test','issue4830-r4b-a'),(pg_sleep(1.5))::text$q$,
    $q$SELECT public.issue_4830_race_session(2,'race-b@mingla.test','issue4830-r4b-b')$q$);
  SELECT COALESCE(sum(i.quantity),0) INTO v_held FROM public.ticket_checkout_session_items i
   WHERE i.free_with_item_id IS NOT NULL AND i.ticket_type_id='48305000-0000-4000-8300-000000000002';
  IF NOT v.b_waited OR v.a LIKE 'ERR:%' OR v.b LIKE 'ERR:%'
     OR COALESCE(jsonb_array_length(v.b::jsonb->'freeItems'),0)<>0
     OR (v.b::jsonb->>'totalCents')::int<>2000 OR v_held<>1 THEN
    RAISE EXCEPTION 'R4b cap race (allow_paid): waited % A % B % held %',v.b_waited,v.a,v.b,v_held;
  END IF;

  -- ---------- R8: per-buyer cap race (same buyer, two sessions) ----------
  SELECT * INTO v FROM public.issue_4830_race_pair(
    $q$SELECT public.issue_4830_race_session(3,'same-buyer@mingla.test','issue4830-r8-a'),(pg_sleep(1.5))::text$q$,
    $q$SELECT public.issue_4830_race_session(3,'same-buyer@mingla.test','issue4830-r8-b')$q$);
  SELECT COALESCE(sum(i.quantity),0) INTO v_held FROM public.ticket_checkout_session_items i
   WHERE i.free_with_item_id IS NOT NULL AND i.ticket_type_id='48305000-0000-4000-8300-000000000003';
  IF NOT v.b_waited OR v.a LIKE 'ERR:%' OR v.b LIKE 'ERR:%' OR v_held<>1 THEN
    RAISE EXCEPTION 'R8 per-buyer race: waited % A % B % held %',v.b_waited,v.a,v.b,v_held;
  END IF;

  -- ---------- R2: the offer ends between quote and session ----------
  v_q := public.issue_3872_ticket_quote('48305000-0000-4000-8200-000000000001',
    jsonb_build_array(jsonb_build_object('ticketTypeId','48305000-0000-4000-8300-000000000004','quantity',2)),
    NULL,NULL,NULL,NULL,'auto',NULL,'race-r2@mingla.test',NULL,NULL,NULL,false);
  IF (v_q#>>'{lines,0,free,quantity}')::int<>1 THEN RAISE EXCEPTION 'R2 quote: %',v_q; END IF;
  SELECT * INTO v FROM public.issue_4830_race_pair(
    $q$SELECT public.issue_4830_race_try($u$UPDATE public.brand_discounts d SET ends_at=now()
         FROM public.brand_discount_targets t
        WHERE t.discount_id=d.id AND t.target_id='48305000-0000-4000-8300-000000000004'
          AND d.kind='buy_x_get_y' RETURNING to_jsonb(d.id)$u$),(pg_sleep(1.5))::text$q$,
    format($q$SELECT public.issue_4830_race_session(4,'race-r2@mingla.test','issue4830-r2',%L)$q$,v_q->>'quoteDigest'));
  IF NOT v.b_waited OR v.b<>'ERR:checkout_quote_changed' THEN
    RAISE EXCEPTION 'R2 ended between quote and session: waited % B %',v.b_waited,v.b;
  END IF;
END
$races$;

-- R2 (second half): ended between session and finalize; the live hold is honoured.
DO $r2b$
DECLARE v_s jsonb; v_o jsonb;
BEGIN
  v_s := public.issue_4830_race_session(5,'race-r2b@mingla.test','issue4830-r2b')::jsonb;
  IF (v_s#>>'{freeItems,0,quantity}')::int<>1 THEN RAISE EXCEPTION 'R2b session: %',v_s; END IF;
  UPDATE public.brand_discounts d SET ends_at=now() FROM public.brand_discount_targets t
   WHERE t.discount_id=d.id AND t.target_id='48305000-0000-4000-8300-000000000005' AND d.kind='buy_x_get_y';
  v_o := public.issue_1930_ticket_checkout_finalize_base((v_s->>'checkoutSessionId')::uuid,'pi_issue4830_r2b','ch_issue4830_r2b',
    'card','issue4830-race-pepper-0123456789abcdef0123456789',NULL,NULL,false);
  IF jsonb_array_length(v_o->'tickets')<>3 THEN RAISE EXCEPTION 'R2b finalize after the offer ended: %',v_o; END IF;
  RAISE NOTICE 'issue_4830_bxgy_races: OK';
END
$r2b$;

-- Cleanup: everything this suite committed (fixtures, orders, helpers, flag).
BEGIN;
DELETE FROM public.ticket_event_dates WHERE ticket_id IN (SELECT id FROM public.tickets WHERE event_id='48305000-0000-4000-8200-000000000001');
DELETE FROM public.tickets WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.order_discount_lines WHERE order_id IN (SELECT id FROM public.orders WHERE event_id='48305000-0000-4000-8200-000000000001');
DELETE FROM public.order_line_items WHERE order_id IN (SELECT id FROM public.orders WHERE event_id='48305000-0000-4000-8200-000000000001');
DELETE FROM public.discount_uses WHERE brand_id='48305000-0000-4000-8100-000000000001';
UPDATE public.ticket_checkout_sessions SET order_id=NULL WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.orders WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.ticket_checkout_session_items WHERE checkout_session_id IN (SELECT id FROM public.ticket_checkout_sessions WHERE event_id='48305000-0000-4000-8200-000000000001');
DELETE FROM public.ticket_checkout_sessions WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.brand_discount_targets WHERE discount_id IN (SELECT id FROM public.brand_discounts WHERE brand_id='48305000-0000-4000-8100-000000000001');
DELETE FROM public.brand_discounts WHERE brand_id='48305000-0000-4000-8100-000000000001';
DELETE FROM public.ticket_types WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.event_dates WHERE event_id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.events WHERE id='48305000-0000-4000-8200-000000000001';
DELETE FROM public.program_brand_rollouts WHERE brand_id='48305000-0000-4000-8100-000000000001';
DELETE FROM public.stripe_connect_accounts WHERE brand_id='48305000-0000-4000-8100-000000000001';
DELETE FROM public.brands WHERE id='48305000-0000-4000-8100-000000000001';
DELETE FROM public.creator_accounts WHERE id='48305000-0000-4000-8000-000000000001';
DELETE FROM auth.users WHERE id='48305000-0000-4000-8000-000000000001';
DROP FUNCTION IF EXISTS public.issue_4830_race_pair(text,text);
DROP FUNCTION IF EXISTS public.issue_4830_race_session(integer,text,text,text);
DROP FUNCTION IF EXISTS public.issue_4830_race_try(text);
UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='buy_x_get_y_enabled';
COMMIT;
