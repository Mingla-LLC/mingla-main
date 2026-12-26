-- Issue #3281 bundle 7f-2: a door pay code saved while its trip is edited, and
-- a date marked cancelled by one column only.
-- Real sessions (dblink), so the TRIP and STEP fixtures are committed in an
-- isolated UUID namespace and removed at the end. Run as supabase_admin after
-- the full chain.
--   ROOM  a date cancelled by its time only gives its venue space back, as one
--         cancelled by its status does (rolled back, nothing committed).
--   STEP  a date gets its cancelled time and its status together, whichever
--         one a write sets; a row that already disagrees is left alone.
--   TRIP  A helper holds the trip's event row. The trip edit starts and must
--         wait for the event before it touches a date. A code for the trip is
--         saved meanwhile without waiting. The helper lets go: the edit ends.
--   STOP  An event cancel is held open. The trip edit starts and waits. The
--         cancel commits: the edit is refused, it does not edit a cancelled trip.
-- FAILS-ON-REVERT: the trip edit not locking the event first -> TRIP (the code
-- waits behind the edit's date, then 40P01) and STOP (the edit succeeds); the
-- event_dates trigger dropped -> STEP; cancelled_at off the space trigger's
-- column list -> ROOM.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;

-- ROOM, first and rolled back: it turns feature flags on.
BEGIN;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;
INSERT INTO public.feature_flags (flag_key, is_enabled)
SELECT k, true FROM unnest(ARRAY['VENUE_OFFERS_READS','VENUE_OFFERS_WRITES']) k
ON CONFLICT (flag_key) DO UPDATE SET is_enabled = true;
INSERT INTO auth.users(id,instance_id,aud,role,email,created_at,updated_at)
VALUES ('3281f7c0-0000-4000-8000-000000000009','00000000-0000-0000-0000-000000000000','authenticated','authenticated','issue3281-f7lock-9@mingla.test',now(),now());
INSERT INTO public.creator_accounts(id,email) VALUES ('3281f7c0-0000-4000-8000-000000000009','issue3281-f7lock-9@mingla.test') ON CONFLICT (id) DO NOTHING;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider)
VALUES ('3281f7c0-0000-4000-8000-0000000000b9','3281f7c0-0000-4000-8000-000000000009','Lock order room','issue-3281-f7lock-9','NGN','paystack');
INSERT INTO public.venue_listings(id,brand_id,slug,name,lat,lng,venue_category,claim_status,country_code)
VALUES ('3281f7c0-0000-4000-8000-0000000000a9','3281f7c0-0000-4000-8000-0000000000b9','issue3281f7lockroom','Lock order room',6.45,3.41,'play','verified','NG');
SELECT set_config('request.jwt.claim.sub','3281f7c0-0000-4000-8000-000000000009',true),
       set_config('request.jwt.claims','{"sub":"3281f7c0-0000-4000-8000-000000000009","role":"authenticated"}',true) \gset room_
SET LOCAL ROLE authenticated;
SELECT (public.issue_4490_manage_space('create','3281f7c0-0000-4000-8000-0000000000a9',
  '{"name":"The Lock Side","setting":"covered","capacity_standing":200}'::jsonb)->>'id') AS room_space \gset
RESET ROLE;
INSERT INTO public.events(id,brand_id,created_by,title,slug,status,venue_id,space_id,space_use)
VALUES ('3281f7c0-0000-4000-8100-000000000009','3281f7c0-0000-4000-8000-0000000000b9','3281f7c0-0000-4000-8000-000000000009','Lock room night','issue-3281-f7lock-room-night','scheduled','3281f7c0-0000-4000-8000-0000000000a9',:'room_space','exclusive');
INSERT INTO public.event_dates(id,event_id,start_at,end_at,is_master,occurrence_key) VALUES
 ('3281f7c0-0000-4000-8200-000000000091','3281f7c0-0000-4000-8100-000000000009',now()+interval '10 days',now()+interval '10 days 4 hours',true,'r1'),
 ('3281f7c0-0000-4000-8200-000000000092','3281f7c0-0000-4000-8100-000000000009',now()+interval '12 days',now()+interval '12 days 4 hours',false,'r2'),
 ('3281f7c0-0000-4000-8200-000000000093','3281f7c0-0000-4000-8100-000000000009',now()+interval '14 days',now()+interval '14 days 4 hours',false,'r3');
CREATE FUNCTION pg_temp.room_claims() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM public.venue_space_claims
   WHERE event_id = '3281f7c0-0000-4000-8100-000000000009' AND state IN ('held','committed') $$;
SELECT pg_temp.room_claims() AS room_before \gset
UPDATE public.event_dates SET status = 'cancelled' WHERE id = '3281f7c0-0000-4000-8200-000000000092';
SELECT pg_temp.room_claims() AS room_status \gset
UPDATE public.event_dates SET cancelled_at = now() WHERE id = '3281f7c0-0000-4000-8200-000000000093';
SELECT pg_temp.room_claims() AS room_time \gset
ROLLBACK;

CREATE FUNCTION pg_temp.clean() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOR r IN
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type = 'uuid'
       AND c.column_name IN ('event_id','brand_id','user_id','account_id','created_by','actor_user_id','edited_by')
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %I::text LIKE %L', r.table_name, r.column_name, '3281f7c0-%');
  END LOOP;
  DELETE FROM public.serving_discover_changes WHERE key::text LIKE '%3281f7c0-%';
  DELETE FROM public.public_search_dirty WHERE entity_id::text LIKE '3281f7c0-%';
  DELETE FROM public.ad_conversions WHERE event_id::text LIKE '%3281f7c0-%';
  DELETE FROM public.events WHERE id::text LIKE '3281f7c0-%';
  DELETE FROM public.brands WHERE id::text LIKE '3281f7c0-%';
  DELETE FROM public.creator_accounts WHERE id::text LIKE '3281f7c0-%';
  DELETE FROM public.profiles WHERE id::text LIKE '3281f7c0-%';
  DELETE FROM auth.users WHERE id::text LIKE '3281f7c0-%';
  SET LOCAL session_replication_role = origin;
END $$;
SELECT pg_temp.clean();  -- a run cut short leaves committed rows

-- Owner 1 has brand 1 with the trip (event 1) and a second trip (event 5) for
-- STOP. Owner 2 and events 2 and 3 are bystanders. Event 4 holds the STEP dates.
INSERT INTO auth.users(id,email) VALUES
  ('3281f7c0-0000-4000-8000-000000000001','issue3281-f7lock-1@mingla.test'),
  ('3281f7c0-0000-4000-8000-000000000002','issue3281-f7lock-2@mingla.test');
INSERT INTO public.creator_accounts(id,email) VALUES
  ('3281f7c0-0000-4000-8000-000000000001','issue3281-f7lock-1@mingla.test'),
  ('3281f7c0-0000-4000-8000-000000000002','issue3281-f7lock-2@mingla.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,pricing_region,pricing_currency)
VALUES ('3281f7c0-0000-4000-8000-0000000000b1','3281f7c0-0000-4000-8000-000000000001','Lock order one','issue-3281-f7lock-1','GBP','stripe','GB','GB','GBP'),
       ('3281f7c0-0000-4000-8000-0000000000b2','3281f7c0-0000-4000-8000-000000000002','Lock order two','issue-3281-f7lock-2','GBP','stripe','GB','GB','GBP');
INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,is_multi_date)
VALUES ('3281f7c0-0000-4000-8100-000000000001','3281f7c0-0000-4000-8000-0000000000b1','3281f7c0-0000-4000-8000-000000000001','Lock trip','issue-3281-f7lock-trip','trip','scheduled','public','UTC','GBP',false),
       ('3281f7c0-0000-4000-8100-000000000002','3281f7c0-0000-4000-8000-0000000000b2','3281f7c0-0000-4000-8000-000000000002','Lock first','issue-3281-f7lock-first','event','scheduled','public','UTC','GBP',false),
       ('3281f7c0-0000-4000-8100-000000000003','3281f7c0-0000-4000-8000-0000000000b2','3281f7c0-0000-4000-8000-000000000002','Lock second','issue-3281-f7lock-second','event','scheduled','public','UTC','GBP',false),
       ('3281f7c0-0000-4000-8100-000000000004','3281f7c0-0000-4000-8000-0000000000b1','3281f7c0-0000-4000-8000-000000000001','Lock step','issue-3281-f7lock-step','event','scheduled','public','UTC','GBP',true),
       ('3281f7c0-0000-4000-8100-000000000005','3281f7c0-0000-4000-8000-0000000000b1','3281f7c0-0000-4000-8000-000000000001','Lock stop','issue-3281-f7lock-stop','trip','scheduled','public','UTC','GBP',false);
DELETE FROM public.event_dates WHERE event_id::text LIKE '3281f7c0-%';
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key)
SELECT ('3281f7c0-0000-4000-8200-00000000000'||n)::uuid,('3281f7c0-0000-4000-8100-00000000000'||n)::uuid,
  now()+interval '10 days',now()+interval '12 days','UTC',true,'k1' FROM unnest(ARRAY[1,2,3,5]) n;

CREATE TEMP TABLE lk_result(pair text, verdict text);
INSERT INTO lk_result VALUES ('ROOM a date cancelled by its time gives its space back',
  CASE WHEN :room_before = 3 AND :room_status = 2 AND :room_time = 1 THEN 'PASS'
       ELSE format('claims went %s, %s, %s (want 3, 2, 1)', :room_before, :room_status, :room_time) END);
CREATE FUNCTION pg_temp.lk_code(n int) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$INSERT INTO public.door_pay_codes(id,brand_id,event_id,event_date_id,code,lines,currency,subtotal_cents,
      fee_cents,total_cents,provider,created_by)
    SELECT '3281f7c0-0000-4000-8400-00000000000%1$s',e.brand_id,e.id,'3281f7c0-0000-4000-8200-00000000000%1$s','KEYZZZZ'||translate('%1$s','123','ABC'),
      '[{"q":1}]','GBP',1500,60,1560,'stripe',e.created_by FROM public.events e WHERE e.id = '3281f7c0-0000-4000-8100-00000000000%1$s'
    RETURNING id::text$q$, n) $$;

-- STEP: one row per case on event 4.
DO $step$
DECLARE v_ev uuid := '3281f7c0-0000-4000-8100-000000000004'; v_id uuid; v_row public.event_dates; v_stamp timestamptz := now() - interval '3 hours';
  v_code public.door_pay_codes;
BEGIN
  -- An update that sets only the time.
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (v_ev, now()+interval '2 days', now()+interval '2 days 3 hours','UTC',true,'s1') RETURNING id INTO v_id;
  INSERT INTO public.door_pay_codes(brand_id,event_id,event_date_id,code,lines,currency,subtotal_cents,fee_cents,total_cents,provider,created_by)
  VALUES ('3281f7c0-0000-4000-8000-0000000000b1',v_ev,v_id,'KEYZZZZS','[{"q":1}]','GBP',1500,60,1560,'stripe','3281f7c0-0000-4000-8000-000000000001');
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (v_ev, now()+interval '9 days', now()+interval '9 days 3 hours','UTC',false,'s9');
  UPDATE public.event_dates SET cancelled_at = v_stamp WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'cancelled' OR v_row.cancelled_at <> v_stamp THEN RAISE EXCEPTION 'time only: % %', v_row.status, v_row.cancelled_at; END IF;
  SELECT * INTO v_code FROM public.door_pay_codes WHERE code = 'KEYZZZZS';
  IF v_code.expires_at > clock_timestamp() THEN RAISE EXCEPTION 'time only: the date''s door code kept its time'; END IF;
  -- An update that sets only the status.
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (v_ev, now()+interval '3 days', now()+interval '3 days 3 hours','UTC',false,'s2') RETURNING id INTO v_id;
  UPDATE public.event_dates SET status = 'cancelled' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'cancelled' OR v_row.cancelled_at IS NULL OR abs(extract(epoch FROM v_row.cancelled_at - now())) > 60 THEN
    RAISE EXCEPTION 'status only: % %', v_row.status, v_row.cancelled_at; END IF;
  -- A cancelled row written again keeps its first time.
  v_stamp := v_row.cancelled_at;
  UPDATE public.event_dates SET status = 'cancelled', cancel_reason = 'said again' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.cancelled_at <> v_stamp THEN RAISE EXCEPTION 'the first cancelled time moved'; END IF;
  -- Inserts.
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key,cancelled_at)
  VALUES (v_ev, now()+interval '4 days', now()+interval '4 days 3 hours','UTC',false,'s3',now()) RETURNING * INTO v_row;
  IF v_row.status <> 'cancelled' THEN RAISE EXCEPTION 'insert with a time: %', v_row.status; END IF;
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key,status)
  VALUES (v_ev, now()+interval '5 days', now()+interval '5 days 3 hours','UTC',false,'s4','cancelled') RETURNING * INTO v_row;
  IF v_row.cancelled_at IS NULL THEN RAISE EXCEPTION 'insert with a status: no time'; END IF;
  -- An ordinary date and an ordinary edit are untouched.
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
  VALUES (v_ev, now()+interval '6 days', now()+interval '6 days 3 hours','UTC',false,'s5') RETURNING id INTO v_id;
  UPDATE public.event_dates SET status = 'active', end_at = end_at + interval '1 hour' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'active' OR v_row.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'an active date changed: % %', v_row.status, v_row.cancelled_at; END IF;
  -- A row that already disagrees is left alone, whatever is written to it, and
  -- so is a cancelled date set back to active.
  SET LOCAL session_replication_role = replica;
  UPDATE public.event_dates SET cancelled_at = now() - interval '1 day' WHERE id = v_id;
  SET LOCAL session_replication_role = origin;
  UPDATE public.event_dates SET status = 'active', cancelled_at = cancelled_at, end_at = end_at + interval '1 hour' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'active' OR v_row.cancelled_at IS NULL THEN RAISE EXCEPTION 'a row that already disagreed changed: % %', v_row.status, v_row.cancelled_at; END IF;
  SELECT id INTO v_id FROM public.event_dates WHERE event_id = v_ev AND occurrence_key = 's4';
  UPDATE public.event_dates SET status = 'active' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'active' OR v_row.cancelled_at IS NULL THEN RAISE EXCEPTION 'a date set back to active changed: % %', v_row.status, v_row.cancelled_at; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.event_dates SET cancelled_at = NULL, status = 'cancelled' WHERE id = v_id;
  SET LOCAL session_replication_role = origin;
  UPDATE public.event_dates SET status = 'cancelled', cancel_reason = 'said twice' WHERE id = v_id RETURNING * INTO v_row;
  IF v_row.status <> 'cancelled' OR v_row.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'a cancelled row with no time changed: % %', v_row.status, v_row.cancelled_at; END IF;
  -- Host's own cancel still writes both, with its reason.
  SELECT id INTO v_id FROM public.event_dates WHERE event_id = v_ev AND occurrence_key = 's9';
  PERFORM set_config('request.jwt.claim.sub','3281f7c0-0000-4000-8000-000000000001',true);
  PERFORM public.business_cancel_event_date(v_ev, v_id, 'The venue closed for the season', false);
  SELECT * INTO v_row FROM public.event_dates WHERE id = v_id;
  IF v_row.status <> 'cancelled' OR v_row.cancelled_at IS NULL OR v_row.cancel_reason IS NULL THEN RAISE EXCEPTION 'Host cancel: % % %', v_row.status, v_row.cancelled_at, v_row.cancel_reason; END IF;
  INSERT INTO lk_result VALUES ('STEP a cancelled date has its time and its status', 'PASS');
EXCEPTION WHEN OTHERS THEN
  INSERT INTO lk_result VALUES ('STEP a cancelled date has its time and its status', SQLSTATE || ' ' || SQLERRM);
END
$step$;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_pair text; v_hold text; v_slow text; v_code text; v_a text; v_b text; v_a_err text; v_b_err text; n int; v_early boolean;
BEGIN
  FOREACH v_pair IN ARRAY ARRAY['TRIP a code saved during a trip edit','STOP a trip edit that waited for a cancel'] LOOP
    IF v_pair LIKE 'TRIP%' THEN
      n := 1;
      v_hold := $q$SELECT id::text FROM public.events WHERE id = '3281f7c0-0000-4000-8100-000000000001' FOR SHARE$q$;
    ELSE
      n := 5;
      v_hold := $q$SELECT public.business_cancel_event('3281f7c0-0000-4000-8100-000000000005')::text
        FROM (SELECT set_config('request.jwt.claim.sub','3281f7c0-0000-4000-8000-000000000001',true)) c$q$;
    END IF;
    v_slow := format($q$SELECT public.biz_update_live_trip('3281f7c0-0000-4000-8100-00000000000%s',
      jsonb_build_object('theme', jsonb_build_object('business_trip', jsonb_build_object('startAt', %L, 'endAt', %L))),
      'The coach leaves a day later')::text
      FROM (SELECT set_config('request.jwt.claim.sub','3281f7c0-0000-4000-8000-000000000001',true)) c$q$,
      n, (now()+interval '11 days')::text, (now()+interval '13 days')::text);
    v_code := pg_temp.lk_code(1);
    BEGIN
      PERFORM dblink_connect('lkh', v_conn); PERFORM dblink_connect('lka', v_conn); PERFORM dblink_connect('lkb', v_conn);
      PERFORM dblink_exec('lkh', 'BEGIN');
      PERFORM 1 FROM dblink('lkh', v_hold) AS t(x text);
      PERFORM dblink_send_query('lka', v_slow);
      PERFORM pg_sleep(0.5);
      IF dblink_is_busy('lka') <> 1 THEN RAISE EXCEPTION 'the edit did not wait for the held event'; END IF;
      v_early := true; v_b := 'none';
      IF n = 1 THEN
        PERFORM dblink_send_query('lkb', v_code);
        PERFORM pg_sleep(0.6);
        v_early := dblink_is_busy('lkb') = 0;
      END IF;
      PERFORM dblink_exec('lkh', 'COMMIT');
      v_a := NULL;
      IF n = 1 THEN
        v_b := NULL;
        SELECT t.x INTO v_b FROM dblink_get_result('lkb', false) AS t(x text);
        v_b_err := dblink_error_message('lkb');
      END IF;
      SELECT t.x INTO v_a FROM dblink_get_result('lka', false) AS t(x text);
      v_a_err := dblink_error_message('lka');
      PERFORM dblink_disconnect(c) FROM unnest(dblink_get_connections()) AS c;
      IF v_b IS NULL THEN RAISE EXCEPTION 'the code was not saved: %', v_b_err; END IF;
      IF v_a IS NULL THEN RAISE EXCEPTION 'the edit failed: %', v_a_err; END IF;
      IF NOT v_early THEN RAISE EXCEPTION 'the code waited behind the edit'; END IF;
      IF n = 1 AND (v_a::jsonb ->> 'ok') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'the trip edit was refused: %', v_a; END IF;
      IF n = 1 AND NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.id = '3281f7c0-0000-4000-8200-000000000001'
          AND d.start_at > now() + interval '10 days 12 hours') THEN RAISE EXCEPTION 'the trip dates did not move'; END IF;
      IF n = 5 AND (v_a::jsonb ->> 'reason') IS DISTINCT FROM 'trip_not_editable_status' THEN
        RAISE EXCEPTION 'an edit that waited for a cancel was not refused: %', v_a; END IF;
      IF n = 5 AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.id = '3281f7c0-0000-4000-8200-000000000005'
          AND d.start_at > now() + interval '10 days 12 hours') THEN RAISE EXCEPTION 'a cancelled trip had its dates moved'; END IF;
      INSERT INTO lk_result VALUES (v_pair, 'PASS');
    EXCEPTION WHEN OTHERS THEN
      -- Recorded, not raised: the clean-up below must always run.
      INSERT INTO lk_result VALUES (v_pair, SQLSTATE || ' ' || SQLERRM);
      PERFORM dblink_disconnect(c) FROM unnest(dblink_get_connections()) AS c;
    END;
  END LOOP;
END
$race$;

SELECT pg_temp.clean();
SELECT pair || ': ' || verdict FROM lk_result;
DO $verdict$
BEGIN
  IF (SELECT count(*) FROM lk_result WHERE verdict = 'PASS') <> 4 THEN
    RAISE EXCEPTION 'issue #3281 7f-2 lock order FAIL: %', (SELECT string_agg(pair || ': ' || verdict, '; ') FROM lk_result WHERE verdict <> 'PASS');
  END IF;
END $verdict$;
SELECT 'issue #3281 7f-2 door code lock order: PASS' AS verdict;
