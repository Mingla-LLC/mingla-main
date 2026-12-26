-- Issue #3281 bundle 7f: cancelling a night while its door payments are moving.
-- Two real sessions (dblink), so fixtures are committed in an isolated UUID
-- namespace and removed at the end. Run as supabase_admin after the full chain.
-- Each pair runs both ways round: the one that starts first keeps its
-- transaction open, the other must wait for it (or not need it) and finish.
--   A closing the night's pay code      B recording a tap that went through
--   C a guest opening a checkout on the code
-- Two more start in the middle of the cancel, once it holds the event:
--   D recording a tap (it holds the tap row, then needs the event)
--   E saving a new pay code priced before the cancel (it waits for the event
--     before its foreign keys touch the brand)
-- And saving a new code against Admin, which changes the event with a plain
-- UPDATE and no row lock first, both ways round:
--   F Admin cancels the event      G Admin deletes it
-- And against a date cancelled by a direct UPDATE, which never locks the event:
--   H a code for that night         I a code with no night chosen
-- And the last two nights of an event cancelled at once, with a code for no
-- night open (the event closes only when both are cancelled):
--   J both by a direct UPDATE   K Host's cancel, then an UPDATE   L the reverse
-- What must hold: nobody ends in a deadlock (40P01), a tap that went through is
-- always recorded, the code never keeps its old time once the night is
-- cancelled, no new code is saved for it, and a checkout is never left linked and
-- payable on it.
-- FAILS-ON-REVERT: the cancel trigger taking the tap rows FOR UPDATE -> 40P01
-- in D; the new-code trigger
-- dropped -> E, F, G; its lock on the event removed -> G (and F),
-- on the dates -> H and I; the cancel trigger not taking turns -> J and K; the cancel trigger dropped -> A, B
-- and C (the code keeps its time and the guest links).
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

CREATE FUNCTION pg_temp.clean() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOR r IN
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type = 'uuid'
       AND c.column_name IN ('event_id','brand_id','user_id','account_id','created_by','source_id','ticket_type_id','checkout_session_id')
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %I::text LIKE %L', r.table_name, r.column_name, '3281f7b0-%');
  END LOOP;
  DELETE FROM public.admin_audit_log WHERE target_id LIKE '3281f7b0-%';
  DELETE FROM public.admin_users WHERE email = 'issue3281-f7race@mingla.test';
  DELETE FROM public.events WHERE id::text LIKE '3281f7b0-%';
  DELETE FROM public.brands WHERE id::text LIKE '3281f7b0-%';
  DELETE FROM public.creator_accounts WHERE id::text LIKE '3281f7b0-%';
  DELETE FROM public.profiles WHERE id::text LIKE '3281f7b0-%';
  DELETE FROM auth.users WHERE id::text LIKE '3281f7b0-%';
  DELETE FROM public.ops_wake_log WHERE job_key = 'issue_4271_door_tap_unfinished_sweep';
  UPDATE public.ops_wake SET kicked_at = NULL, kick_request_id = NULL WHERE job_key = 'issue_4271_door_tap_unfinished_sweep';
  SET LOCAL session_replication_role = origin;
END $$;
SELECT pg_temp.clean();  -- a run cut short leaves committed rows

-- One event per run of a pair: event n, night, tier, code, tap and checkout share n.
INSERT INTO auth.users(id,email) VALUES ('3281f7b0-0000-4000-8000-000000000001','issue3281-f7race@mingla.test');
INSERT INTO public.admin_users(email,status) VALUES ('issue3281-f7race@mingla.test','active');
INSERT INTO public.creator_accounts(id,email) VALUES ('3281f7b0-0000-4000-8000-000000000001','issue3281-f7race@mingla.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
  pricing_region,pricing_currency,payout_hold_cutover_at)
VALUES ('3281f7b0-0000-4000-8000-000000000002','3281f7b0-0000-4000-8000-000000000001','Door race test','issue-3281-f7race',
  'GBP','stripe','GB','GB','GBP',now()-interval '1 day');
INSERT INTO public.stripe_connect_accounts(brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency)
VALUES ('3281f7b0-0000-4000-8000-000000000002','acct_issue3281f7race',true,true,'GB','gbp');
INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,is_multi_date)
SELECT ('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,'3281f7b0-0000-4000-8000-000000000002','3281f7b0-0000-4000-8000-000000000001',
  'Race '||n,'issue-3281-f7race-'||n,'event','scheduled','public','UTC','GBP',false FROM generate_series(1,15) n;
DELETE FROM public.event_dates WHERE event_id::text LIKE '3281f7b0-%';
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
SELECT ('3281f7b0-0000-4000-8200-00000000000'||to_hex(n))::uuid,('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,
  now()+interval '1 day',now()+interval '1 day 3 hours','UTC',true,'k1' FROM generate_series(1,15) n;
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
  min_purchase_qty,max_purchase_qty,available_online,available_in_person)
SELECT ('3281f7b0-0000-4000-8300-00000000000'||to_hex(n))::uuid,('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,'Door',1500,'GBP',false,
  100,false,1,10,true,true FROM generate_series(1,15) n;
INSERT INTO public.door_pay_codes(id,brand_id,event_id,event_date_id,code,lines,currency,subtotal_cents,fee_cents,total_cents,
  provider,status,expires_at,created_by)
SELECT ('3281f7b0-0000-4000-8400-00000000000'||to_hex(n))::uuid,'3281f7b0-0000-4000-8000-000000000002',
  ('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,('3281f7b0-0000-4000-8200-00000000000'||to_hex(n))::uuid,
  'RACE'||translate(lpad(n::text,4,'0'),'01','AB'),
  jsonb_build_array(jsonb_build_object('ticketTypeId','3281f7b0-0000-4000-8300-00000000000'||to_hex(n),'quantity',1)),
  'GBP',1500,60,1560,'stripe','open',now()+interval '10 minutes','3281f7b0-0000-4000-8000-000000000001' FROM generate_series(1,15) n;
INSERT INTO public.door_tap_intents(id,brand_id,event_id,event_date_id,client_request_id,lines,currency,subtotal_cents,fee_cents,
  total_cents,application_fee_cents,stripe_account_id,created_by,stripe_payment_intent_id)
SELECT ('3281f7b0-0000-4000-8500-00000000000'||to_hex(n))::uuid,'3281f7b0-0000-4000-8000-000000000002',
  ('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,('3281f7b0-0000-4000-8200-00000000000'||to_hex(n))::uuid,gen_random_uuid(),
  jsonb_build_array(jsonb_build_object('ticketTypeId','3281f7b0-0000-4000-8300-00000000000'||to_hex(n),'name','Door','quantity',1,'unitCents',1500)),
  'GBP',1500,60,1560,60,'acct_issue3281f7race','3281f7b0-0000-4000-8000-000000000001','pi_issue3281f7race'||to_hex(n) FROM generate_series(1,15) n;
INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,buyer_phone_e164,total_cents,currency,
  status,idempotency_key,expires_at)
SELECT ('3281f7b0-0000-4000-8600-00000000000'||to_hex(n))::uuid,('3281f7b0-0000-4000-8100-00000000000'||to_hex(n))::uuid,
  '3281f7b0-0000-4000-8000-000000000002','Guest','guest.f7race@example.test','+447700900124',1560,'GBP','awaiting_web_redirect',
  'f7race-'||n,now()+interval '15 minutes' FROM generate_series(1,15) n;

CREATE TEMP TABLE f7_result(pair text, verdict text);

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_cancel text; v_other text; v_first text; v_second text; v_a text; v_b text; v_name text; n int; v_second_err text;
  v_code public.door_pay_codes; v_tap public.door_tap_intents;
BEGIN
  FOR n IN 1..15 LOOP
    v_name := (ARRAY['A close after the cancel','A close before the cancel','B tap after the cancel','B tap before the cancel',
      'C link after the cancel','C link before the cancel','D tap during the cancel','E new code during the cancel',
      'F new code after Admin cancels','F new code before Admin cancels','G new code after Admin deletes','G new code before Admin deletes',
      'H new code after a direct date cancel','H new code before a direct date cancel','I code with no night before a direct date cancel'])[n];
    v_cancel := CASE WHEN n <= 8 THEN format($q$SELECT public.business_cancel_event_date('3281f7b0-0000-4000-8100-00000000000%1$s',
      '3281f7b0-0000-4000-8200-00000000000%1$s','The venue closed for the season',false)::text
      FROM (SELECT set_config('request.jwt.claim.sub','3281f7b0-0000-4000-8000-000000000001',true)) c$q$, n)
      WHEN n >= 13 THEN format($q$UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now()
        WHERE id = '3281f7b0-0000-4000-8200-00000000000%s' RETURNING id::text$q$, to_hex(n))
      ELSE format($q$SELECT public.%2$s::text
      FROM (SELECT set_config('request.jwt.claim.sub','3281f7b0-0000-4000-8000-000000000001',true)) c$q$, to_hex(n),
        format(CASE WHEN n <= 10 THEN $q$admin_cancel_offering('3281f7b0-0000-4000-8100-00000000000%s','race')$q$
                    ELSE $q$admin_set_offering_deleted('3281f7b0-0000-4000-8100-00000000000%s',true,'race')$q$ END, to_hex(n))) END;
    v_other := CASE
      WHEN n <= 2 THEN format($q$SELECT public.issue_4271_door_pay_code_close('3281f7b0-0000-4000-8400-00000000000%s','cancelled',ARRAY[]::text[])::text$q$, n)
      WHEN n IN (3,4,7) THEN format($q$SELECT public.biz_door_tap_record('pi_issue3281f7race%1$s','ch_issue3281f7race%1$s',1560,'visa','4242')::text$q$, n)
      WHEN n >= 8 THEN format($q$INSERT INTO public.door_pay_codes(id,brand_id,event_id,event_date_id,code,lines,currency,subtotal_cents,
          fee_cents,total_cents,provider,created_by)
        SELECT '3281f7b0-0000-4000-8400-00000000001%1$s',brand_id,event_id,CASE WHEN %2$s < 15 THEN event_date_id END,'RACEZZ'||translate(lpad('%2$s',2,'0'),'01','AB'),lines,currency,subtotal_cents,
          fee_cents,total_cents,provider,created_by FROM public.door_pay_codes WHERE id = '3281f7b0-0000-4000-8400-00000000000%1$s'
        RETURNING id::text$q$, to_hex(n), n)
      ELSE format($q$SELECT public.issue_4271_door_pay_code_link_session('3281f7b0-0000-4000-8400-00000000000%1$s','3281f7b0-0000-4000-8600-00000000000%1$s')$q$, n)
    END;
    IF n IN (7,8) THEN
      v_first := format($q$SELECT id::text FROM public.events WHERE id = '3281f7b0-0000-4000-8100-00000000000%s' FOR UPDATE$q$, n);
      v_second := v_other;
    ELSIF n % 2 = 1 AND n < 15 THEN v_first := v_cancel; v_second := v_other; ELSE v_first := v_other; v_second := v_cancel; END IF;
    BEGIN
      PERFORM dblink_connect('f7a', v_conn); PERFORM dblink_connect('f7b', v_conn);
      PERFORM dblink_exec('f7a', 'BEGIN');
      SELECT t.x INTO v_a FROM dblink('f7a', v_first) AS t(x text);
      PERFORM dblink_send_query('f7b', v_second);
      PERFORM pg_sleep(0.4);
      IF dblink_is_busy('f7b') <> 1 THEN
        RAISE EXCEPTION 'the second session did not wait for the first (no shared lock)';
      END IF;
      IF n IN (7,8) THEN SELECT t.x INTO v_a FROM dblink('f7a', v_cancel) AS t(x text); END IF;
      PERFORM dblink_exec('f7a', 'COMMIT');
      v_b := NULL;
      SELECT t.x INTO v_b FROM dblink_get_result('f7b', false) AS t(x text);
      v_second_err := dblink_error_message('f7b');
      IF n IN (8,9,11,13) THEN
        IF v_b IS NOT NULL OR v_second_err NOT LIKE '%door_event_unavailable%' THEN
          RAISE EXCEPTION 'the new code was not refused as closed: % %', v_b, v_second_err;
        END IF;
      ELSIF v_b IS NULL THEN RAISE EXCEPTION 'the second session failed: %', v_second_err; END IF;
      PERFORM dblink_disconnect('f7a'); PERFORM dblink_disconnect('f7b');

      SELECT * INTO v_code FROM public.door_pay_codes WHERE id = ('3281f7b0-0000-4000-8400-00000000000'||to_hex(n))::uuid;
      SELECT * INTO v_tap FROM public.door_tap_intents WHERE id = ('3281f7b0-0000-4000-8500-00000000000'||to_hex(n))::uuid;
      IF public.issue_3281_door_sale_closed(v_code.event_id, v_code.event_date_id) IS NULL THEN
        RAISE EXCEPTION 'the sale was not closed';
      END IF;
      IF n IN (10,12,14,15) AND NOT EXISTS (SELECT 1 FROM public.door_pay_codes
          WHERE id = ('3281f7b0-0000-4000-8400-00000000001'||to_hex(n))::uuid) THEN
        RAISE EXCEPTION 'the code saved first is gone';
      END IF;
      IF n <= 2 AND v_code.status <> 'cancelled' THEN RAISE EXCEPTION 'the code was not closed: %', v_code.status; END IF;
      IF n IN (3,4,7) AND (v_tap.status <> 'recorded' OR v_tap.order_id IS NULL) THEN RAISE EXCEPTION 'the paid tap was not recorded: %', v_tap.status; END IF;
      IF EXISTS (SELECT 1 FROM public.door_pay_codes c WHERE c.event_id = v_code.event_id
          AND c.status IN ('open','opened') AND c.expires_at > clock_timestamp()) THEN
        RAISE EXCEPTION 'a code kept its old time';
      END IF;
      IF n = 5 AND v_b <> 'expired' THEN RAISE EXCEPTION 'the guest was let in after the cancel: %', v_b; END IF;
      IF n = 6 AND EXISTS (SELECT 1 FROM public.ticket_checkout_sessions
          WHERE id = '3281f7b0-0000-4000-8600-000000000006' AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'the checkout linked before the cancel is still payable';
      END IF;
      INSERT INTO f7_result VALUES (v_name, 'PASS');
    EXCEPTION WHEN OTHERS THEN
      -- Recorded, not raised: the clean-up below must always run.
      INSERT INTO f7_result VALUES (v_name, SQLSTATE || ' ' || SQLERRM);
      PERFORM dblink_disconnect(c) FROM unnest(dblink_get_connections()) AS c;
    END;
  END LOOP;
END
$race$;

-- J, K, L: event a, b, c with two nights each and one code for no night.
INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,is_multi_date)
SELECT ('3281f7b0-0000-4000-8100-0000000001'||x)::uuid,'3281f7b0-0000-4000-8000-000000000002','3281f7b0-0000-4000-8000-000000000001',
  'Two nights '||x,'issue-3281-f7race-two-'||x,'event','scheduled','public','UTC','GBP',true FROM unnest(ARRAY['0a','0b','0c']) x;
DELETE FROM public.event_dates WHERE event_id::text LIKE '3281f7b0-0000-4000-8100-0000000001%';
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
SELECT ('3281f7b0-0000-4000-8200-000000000'||d||x)::uuid,('3281f7b0-0000-4000-8100-0000000001'||x)::uuid,
  now()+make_interval(days => d),now()+make_interval(days => d, hours => 3),'UTC',d = 1,'k'||d
  FROM unnest(ARRAY['0a','0b','0c']) x, generate_series(1,2) d;
INSERT INTO public.door_pay_codes(id,brand_id,event_id,code,lines,currency,subtotal_cents,fee_cents,total_cents,provider,status,expires_at,created_by)
SELECT ('3281f7b0-0000-4000-8400-0000000001'||x)::uuid,'3281f7b0-0000-4000-8000-000000000002',('3281f7b0-0000-4000-8100-0000000001'||x)::uuid,
  'RACETW'||upper(translate(x,'0','X')),
  jsonb_build_array(jsonb_build_object('ticketTypeId','3281f7b0-0000-4000-8300-000000000001','quantity',1)),
  'GBP',1500,60,1560,'stripe','open',now()+interval '10 minutes','3281f7b0-0000-4000-8000-000000000001' FROM unnest(ARRAY['0a','0b','0c']) x;

DO $two$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  x text; v_name text; v_sql text[]; v_a text; v_b text; v_err text; d int;
BEGIN
  FOREACH x IN ARRAY ARRAY['0a','0b','0c'] LOOP
    v_name := CASE x WHEN '0a' THEN 'J last two nights, both direct' WHEN '0b' THEN 'K last two nights, Host then direct'
      ELSE 'L last two nights, direct then Host' END;
    v_sql := ARRAY[]::text[];
    FOR d IN 1..2 LOOP
      v_sql := v_sql || CASE WHEN (x = '0b' AND d = 1) OR (x = '0c' AND d = 2) THEN
        format($q$SELECT public.business_cancel_event_date('3281f7b0-0000-4000-8100-0000000001%1$s','3281f7b0-0000-4000-8200-000000000%2$s%1$s',
          'The venue closed for the season',false)::text
          FROM (SELECT set_config('request.jwt.claim.sub','3281f7b0-0000-4000-8000-000000000001',true)) c$q$, x, d)
      ELSE format($q$UPDATE public.event_dates SET status = 'cancelled', cancelled_at = now()
        WHERE id = '3281f7b0-0000-4000-8200-000000000%2$s%1$s' RETURNING id::text$q$, x, d) END;
    END LOOP;
    BEGIN
      PERFORM dblink_connect('f7a', v_conn); PERFORM dblink_connect('f7b', v_conn);
      PERFORM dblink_exec('f7a', 'BEGIN');
      SELECT t.x INTO v_a FROM dblink('f7a', v_sql[1]) AS t(x text);
      PERFORM dblink_send_query('f7b', v_sql[2]);
      PERFORM pg_sleep(0.4);
      PERFORM dblink_exec('f7a', 'COMMIT');
      v_b := NULL;
      SELECT t.x INTO v_b FROM dblink_get_result('f7b', false) AS t(x text);
      v_err := dblink_error_message('f7b');
      IF v_b IS NULL THEN RAISE EXCEPTION 'the second session failed: %', v_err; END IF;
      PERFORM dblink_disconnect('f7a'); PERFORM dblink_disconnect('f7b');
      IF EXISTS (SELECT 1 FROM public.event_dates e WHERE e.event_id = ('3281f7b0-0000-4000-8100-0000000001'||x)::uuid AND e.cancelled_at IS NULL) THEN
        RAISE EXCEPTION 'a night was not cancelled: % %', v_a, v_b;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.door_pay_codes c WHERE c.id = ('3281f7b0-0000-4000-8400-0000000001'||x)::uuid
          AND c.expires_at <= clock_timestamp()) THEN
        RAISE EXCEPTION 'the code for no night kept its old time';
      END IF;
      INSERT INTO f7_result VALUES (v_name, 'PASS');
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO f7_result VALUES (v_name, SQLSTATE || ' ' || SQLERRM);
      PERFORM dblink_disconnect(c) FROM unnest(dblink_get_connections()) AS c;
    END;
  END LOOP;
END
$two$;

SELECT pg_temp.clean();
SELECT pair || ': ' || verdict FROM f7_result;
DO $verdict$
BEGIN
  IF (SELECT count(*) FROM f7_result WHERE verdict = 'PASS') <> 18 THEN
    RAISE EXCEPTION 'issue #3281 7f races FAIL: %', (SELECT string_agg(pair || ': ' || verdict, '; ') FROM f7_result WHERE verdict <> 'PASS');
  END IF;
END $verdict$;
SELECT 'issue #3281 7f door payments cancel races: PASS' AS verdict;
