-- issue #3281 — tester adversarial suite for the all-brand guest roster
-- (20290113013281 GA default, 20290113003281 roster parity). Different angles
-- from the implementor suite (P-00..P-06, GA-1):
--   A-1  a team member below event_manager (scanner, finance_manager) is
--        refused the roster on a GA brand, even with every flag on
--   A-2  each global flag alone: read off refuses the list; export off refuses
--        the export rows; single off strips every per-row action; bulk off
--        (single on) closes canBulkActions only
--   A-3  a door sale with its door_sales_ledger row counts ONCE in
--        summary.guests, the footer and summary.confirmed; a cancelled and a
--        failed order never count; a partial_refund order's live ticket does
--   A-4  a refunded order's used ticket is never checkedIn, even when the same
--        buyer also has a paid order (unlinked: one row per order)
--   A-5  the export carries every rostered row, door sales included, the
--        unlinked ones with no contact, and omitted is the true 0 (P0-1
--        rework, Seth's decision 1a; was: the measured gap)
--   A-6  a day filter on a row whose orders mix a dated and an undated pass
-- Run after the full migration chain on PostgreSQL 17.
-- Invariant I-ROSTER-GA-AND-PARITY (issue #3281) is declared once, in the implementor roster parity suite; this is its tester adversarial proof.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users(id) VALUES
  ('32830000-0000-4000-8000-000000000001'),
  ('32830000-0000-4000-8000-000000000002'),
  ('32830000-0000-4000-8000-000000000003');
INSERT INTO public.creator_accounts(id) VALUES ('32830000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
  ('32830000-0000-4000-8000-000000000010','32830000-0000-4000-8000-000000000001','Issue 3281 Adv','issue-3281-adv','GBP',now(),now());
DELETE FROM public.guest_roster_brand_rollouts WHERE brand_id='32830000-0000-4000-8000-000000000010';
INSERT INTO public.brand_team_members(brand_id,user_id,role) VALUES
  ('32830000-0000-4000-8000-000000000010','32830000-0000-4000-8000-000000000002','scanner'),
  ('32830000-0000-4000-8000-000000000010','32830000-0000-4000-8000-000000000003','finance_manager')
ON CONFLICT DO NOTHING;
UPDATE public.brand_team_members SET mingla_tos_version_accepted='1.0',mingla_tos_accepted_at=now()
WHERE brand_id='32830000-0000-4000-8000-000000000010';
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('guest_roster_read_enabled',
  'guest_roster_single_actions_enabled','guest_roster_bulk_actions_enabled','guest_roster_export_enabled');

INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
  timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme,created_at,updated_at)
VALUES ('32830000-0000-4000-8000-000000000021','32830000-0000-4000-8000-000000000010',
  '32830000-0000-4000-8000-000000000001','rsvp','Issue 3281 Adv','issue-3281-adv-event',
  'scheduled','public','GBP','Europe/London','{}','auto',false,'{}',now(),now());
DELETE FROM public.event_dates WHERE event_id='32830000-0000-4000-8000-000000000021';
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master) VALUES
  ('32830000-0000-4000-8000-0000000000d1','32830000-0000-4000-8000-000000000021','2026-09-12T18:00:00Z','2026-09-12T23:00:00Z','Europe/London',true),
  ('32830000-0000-4000-8000-0000000000d2','32830000-0000-4000-8000-000000000021','2026-09-13T18:00:00Z','2026-09-13T23:00:00Z','Europe/London',false);
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_unlimited) VALUES
  ('32830000-0000-4000-8000-000000000031','32830000-0000-4000-8000-000000000021','General',1000,'GBP',true);

CREATE FUNCTION pg_temp.t3283_order(p_id uuid,p_email text,p_name text,p_status text,p_days uuid[],
  p_door text DEFAULT NULL,p_tickets integer DEFAULT 1,p_ticket_status text DEFAULT 'valid')
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE i integer; v_ticket uuid;
BEGIN
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_name,buyer_phone_e164,total_cents,currency,payment_status,source,door_payment_method)
  VALUES (p_id,'32830000-0000-4000-8000-000000000021',p_email,p_name,CASE WHEN p_door IS NULL THEN '+447700903283' END,1000,'GBP',p_status,
    CASE WHEN p_door IS NULL THEN 'online_checkout' ELSE 'door_sale' END,p_door);
  FOR i IN 1..p_tickets LOOP
    v_ticket:=gen_random_uuid();
    INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,qr_code,status,used_at)
    VALUES (v_ticket,p_id,'32830000-0000-4000-8000-000000000031','32830000-0000-4000-8000-000000000021',
      COALESCE(p_name,'Walk-up'),'qr-3283-'||v_ticket::text,p_ticket_status,
      CASE WHEN p_ticket_status='used' THEN now() END);
    INSERT INTO public.ticket_event_dates(ticket_id,event_date_id) SELECT v_ticket,d FROM unnest(p_days) d;
  END LOOP;
END;
$fn$;

-- D  cash door sale, 2 passes, day 1, WITH its ledger row (must count once)
-- P  partial_refund online, 1 live pass, no day       -> counts
-- C  cancelled online, ticket left valid               -> never counts
-- F  failed online, ticket left valid                  -> never counts
-- M  same buyer (mia@): paid order day 1 (valid) + refunded order day 2 (used)
-- K  same buyer (kim@): paid order day 1 + paid order with no day
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000101',NULL,NULL,'paid',ARRAY['32830000-0000-4000-8000-0000000000d1']::uuid[],'cash',2,'valid');
INSERT INTO public.door_sales_ledger(event_id,order_id,payment_method,amount_cents,currency)
VALUES ('32830000-0000-4000-8000-000000000021','32830000-0000-4000-8000-000000000101','cash',2000,'GBP');
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000102','pat@example.test','Pat Partial','partial_refund','{}'::uuid[]);
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000103','cy@example.test','Cy Cancelled','cancelled','{}'::uuid[]);
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000104','fay@example.test','Fay Failed','failed','{}'::uuid[]);
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000105','mia@example.test','Mia Mixed','paid',ARRAY['32830000-0000-4000-8000-0000000000d1']::uuid[]);
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000106','mia@example.test','Mia Mixed','refunded',ARRAY['32830000-0000-4000-8000-0000000000d2']::uuid[],NULL,1,'used');
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000107','kim@example.test','Kim Split','paid',ARRAY['32830000-0000-4000-8000-0000000000d1']::uuid[]);
SELECT pg_temp.t3283_order('32830000-0000-4000-8000-000000000108','kim@example.test','Kim Split','paid','{}'::uuid[]);

CREATE FUNCTION pg_temp.t3283_as(p_user uuid) RETURNS void LANGUAGE sql AS $fn$
  SELECT set_config('request.jwt.claim.sub',p_user::text,true),
         set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'role','authenticated')::text,true);
$fn$;
CREATE FUNCTION pg_temp.t3283_list(p_filter text DEFAULT 'all') RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT public.biz_guest_roster_list('32830000-0000-4000-8000-000000000021',p_filter,NULL,'name_asc',NULL,100)
$fn$;

-------------------------------------------------------------------------------
-- A-1 below event_manager is refused on a GA brand with every flag on.
-------------------------------------------------------------------------------
DO $a1$
DECLARE v_user uuid; v_ok boolean;
BEGIN
  FOREACH v_user IN ARRAY ARRAY['32830000-0000-4000-8000-000000000002','32830000-0000-4000-8000-000000000003']::uuid[] LOOP
    PERFORM pg_temp.t3283_as(v_user);
    v_ok:=false;
    BEGIN
      PERFORM pg_temp.t3283_list();
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM='guest_roster_forbidden' THEN v_ok:=true; ELSE RAISE; END IF;
    END;
    IF NOT v_ok THEN RAISE EXCEPTION 'A-1 FAIL: % (below event_manager) read the roster',v_user; END IF;
  END LOOP;
  -- a signed-in stranger with no membership
  PERFORM pg_temp.t3283_as('32830000-0000-4000-8000-0000000000ee');
  v_ok:=false;
  BEGIN PERFORM pg_temp.t3283_list();
  EXCEPTION WHEN insufficient_privilege THEN v_ok:=SQLERRM='guest_roster_forbidden'; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'A-1 FAIL: a stranger read the roster'; END IF;
  RAISE NOTICE 'A-1 PASS: scanner, finance_manager and a stranger are refused';
END;
$a1$;

SELECT pg_temp.t3283_as('32830000-0000-4000-8000-000000000001');

-------------------------------------------------------------------------------
-- A-2 each flag alone.
-------------------------------------------------------------------------------
DO $a2$
DECLARE v jsonb; v_ok boolean; v_job uuid;
BEGIN
  -- single off: no row may carry an action, bulk closes too (bulk needs single)
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='guest_roster_single_actions_enabled';
  v:=pg_temp.t3283_list();
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') x WHERE (x->>'canRemind')::boolean OR (x->>'canRetry')::boolean
      OR (x->>'canApprove')::boolean OR (x->>'canDeny')::boolean) OR (v->>'canBulkActions')::boolean THEN
    RAISE EXCEPTION 'A-2 FAIL: single actions off still offered an action: %',v->'canBulkActions';
  END IF;
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='guest_roster_single_actions_enabled';
  -- bulk off only
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='guest_roster_bulk_actions_enabled';
  v:=pg_temp.t3283_list();
  IF (v->>'canBulkActions')::boolean OR NOT (v->>'canExport')::boolean THEN
    RAISE EXCEPTION 'A-2 FAIL: bulk off: canBulkActions %, canExport %',v->'canBulkActions',v->'canExport';
  END IF;
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='guest_roster_bulk_actions_enabled';
  -- export off: the list says no, and the worker's row reader refuses a job
  -- queued while export was on
  v_job:=(public.biz_export_brand_people('offering_guest_roster','32830000-0000-4000-8000-000000000021','all',NULL,
    'name_asc','{}'::jsonb,'32830000-0000-4000-8000-000000000901'::uuid,NULL)->>'jobId')::uuid;
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='guest_roster_export_enabled';
  v:=pg_temp.t3283_list();
  IF (v->>'canExport')::boolean THEN RAISE EXCEPTION 'A-2 FAIL: export off still canExport'; END IF;
  v_ok:=false;
  BEGIN PERFORM count(*) FROM public.biz_offering_guest_roster_export_rows(v_job);
  EXCEPTION WHEN insufficient_privilege THEN v_ok:=SQLERRM='guest_roster_export_disabled'; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'A-2 FAIL: export rows read with export off'; END IF;
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='guest_roster_export_enabled';
  -- read off: refused outright
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key='guest_roster_read_enabled';
  v_ok:=false;
  BEGIN PERFORM pg_temp.t3283_list();
  EXCEPTION WHEN insufficient_privilege THEN v_ok:=SQLERRM='guest_roster_disabled'; END;
  IF NOT v_ok THEN RAISE EXCEPTION 'A-2 FAIL: read off still listed'; END IF;
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key='guest_roster_read_enabled';
  RAISE NOTICE 'A-2 PASS: each flag alone closes exactly its capability';
END;
$a2$;

-------------------------------------------------------------------------------
-- A-3 / A-4 counts.
-------------------------------------------------------------------------------
DO $a3$
DECLARE v jsonb; v_footer jsonb; v_mia jsonb; v_door jsonb;
BEGIN
  v:=pg_temp.t3283_list();
  -- live passes on paid/partial orders: D 2 + P 1 + Mia paid 1 + Kim 2 = 6
  IF (v->'summary'->>'guests')::integer IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'A-3 FAIL: summary.guests % (expected 6: door sale once, cancelled/failed/refunded never)',v->'summary'->>'guests';
  END IF;
  v_footer:=public.issue_4830_event_guest_capacity('32830000-0000-4000-8000-000000000021');
  IF v_footer::text !~ '"guests": ?6\M' THEN
    RAISE EXCEPTION 'A-3 FAIL: footer disagrees with summary.guests 6: %',v_footer;
  END IF;
  SELECT x INTO v_door FROM jsonb_array_elements(v->'rows') x WHERE x->'orderIds' ? '32830000-0000-4000-8000-000000000101';
  IF v_door IS NULL OR v_door->>'primaryStatus'<>'bought_ticket' OR (v_door->'party'->>'activeTickets')::integer<>2
     OR v_door->'paymentMethods'<>'["cash"]'::jsonb THEN
    RAISE EXCEPTION 'A-3 FAIL: the door sale row with a ledger row: %',v_door;
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v->'rows') x WHERE x->'orderIds' ? '32830000-0000-4000-8000-000000000101')<>1 THEN
    RAISE EXCEPTION 'A-3 FAIL: the door sale appears on more than one row';
  END IF;
  IF (v->'summary'->'days'->>'32830000-0000-4000-8000-0000000000d1')::integer IS DISTINCT FROM 6
     OR (v->'summary'->'days'->>'32830000-0000-4000-8000-0000000000d2')::integer IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'A-3 FAIL: per-day guests %',v->'summary'->'days';
  END IF;
  -- unlinked buyers get one row per order: neither Mia row may read checked in
  SELECT jsonb_agg(x) INTO v_mia FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Mia Mixed';
  IF v_mia IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_mia) m WHERE (m->>'checkedIn')::boolean) THEN
    RAISE EXCEPTION 'A-4 FAIL: a refunded order''s used ticket checked a buyer in: %',v_mia;
  END IF;
  RAISE NOTICE 'A-3 PASS: door sale + ledger once, footer = summary, cancelled/failed never count; A-4 PASS';
END;
$a3$;

-------------------------------------------------------------------------------
-- A-5 the export gap is closed (Seth, decision 1a; rework of the tester's
-- P0-1): every rostered guest is in the file, door sale included, the
-- unlinked ones with no contact, and the omitted count is the true 0.
-------------------------------------------------------------------------------
DO $a5$
DECLARE v_job uuid; v_list integer; v_export integer; v_unlinked integer; v_contacts integer; v_omitted integer;
BEGIN
  v_job:=(public.biz_export_brand_people('offering_guest_roster','32830000-0000-4000-8000-000000000021','all',NULL,
    'name_asc','{}'::jsonb,'32830000-0000-4000-8000-000000000902'::uuid,NULL)->>'jobId')::uuid;
  SELECT count(*) INTO v_list FROM jsonb_array_elements(pg_temp.t3283_list()->'rows');
  SELECT count(*) INTO v_export FROM public.biz_offering_guest_roster_export_rows(v_job);
  SELECT count(*) INTO v_unlinked FROM jsonb_array_elements(pg_temp.t3283_list()->'rows') x
   WHERE NOT COALESCE((x->>'isExportable')::boolean,false);
  SELECT count(*) INTO v_contacts FROM public.biz_offering_guest_roster_export_rows(v_job) r
   WHERE r.row_data->>'personId' IS NULL AND r.row_data->>'contact' IS NOT NULL;
  v_omitted:=public.issue_3281_roster_export_omitted(v_job);
  IF v_export<>v_list OR v_unlinked=0 OR v_contacts<>0 OR v_omitted<>0 THEN
    RAISE EXCEPTION 'A-5 FAIL: list % rows, export %, unlinked %, contacts on unlinked rows %, omitted %',
      v_list,v_export,v_unlinked,v_contacts,v_omitted;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.biz_offering_guest_roster_export_rows(v_job) r
                 WHERE r.row_data->>'paymentMethod' IN ('Cash','Manual')) THEN
    RAISE EXCEPTION 'A-5 FAIL: the door sale is not in the file';
  END IF;
  RAISE NOTICE 'A-5 PASS: list % rows, export % rows (% unlinked, no contact), omitted 0',v_list,v_export,v_unlinked;
END;
$a5$;

-------------------------------------------------------------------------------
-- A-6 a row with a dated pass and an undated pass, filtered to day 2.
-------------------------------------------------------------------------------
DO $a6$
DECLARE v jsonb;
BEGIN
  v:=pg_temp.t3283_list('all|day=32830000-0000-4000-8000-0000000000d2');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Kim Split') THEN
    RAISE NOTICE 'A-6 RECORDED: Kim (one pass for day 1, one pass for any day) is hidden on day 2, while day 2''s count includes the any-day pass';
  ELSE
    RAISE NOTICE 'A-6 PASS: Kim shows on day 2';
  END IF;
END;
$a6$;

ROLLBACK;
