-- MINGLA-INVARIANT: I-ROSTER-GA-AND-PARITY | issue #3281 | guests are live tickets (valid, used or transferred) on paid or partly refunded orders, door sales once through their order; a live brand with no guest_roster_brand_rollouts row reads as 'ga' (an explicit row, 'dark' included, wins; a deleted or unknown brand is 'dark'); an unlinked order on the server roster reads its commerce truth (a paid door sale is a confirmed "Walk-up" with its payment method), rows carry their door payment methods and event days, '<filter>|day=<uuid>' keeps the rows on that day by the legacy rule, the summary counts live passes per day, and the roster export rows carry the worker's columns, day and payment method included.
-- issue #3281 — the server guest roster on for every brand:
--   20290111043281_issue_3281_roster_parity.sql    (door sales, days, export; applied first)
--   20290112003281_issue_3281_guest_roster_ga.sql  (no row means 'ga'; applied last)
-- Run after the full migration chain on PostgreSQL 17.
--
--   P-00  both migrations refuse a second run (drift guard), and the parity
--         one changes nothing when refused, grants included (atomic)
--   P-01  helper grants: no client role, service_role included, may call them
--   GA-1  rollout: no row = 'ga' with every capability its flag allows; an
--         explicit 'dark' row wins; a deleted brand and an unknown brand are
--         'dark'; flags off still mean off
--   P-02  door sales: a nameless cash sale is "Walk-up", bought_ticket, CASH,
--         and counts as confirmed; a refunded unlinked order reads refunded;
--         a pending one stays unlinked_guest; the guest-count rule (#4830):
--         summary.guests counts live tickets on paid orders only, so two
--         refunded door sales whose tickets were left valid/used count
--         nowhere (not active, not checked in, not a guest)
--   P-03  #4830 free tickets (a free line, outside capacity) still show and
--         count as active tickets on their order's row
--   P-04  days: the legacy rule per row, invalid day filters refused (22023),
--         paging under a day equals one page, a cursor never crosses days
--         (PT409), per-day pass counts in the summary
--   P-06  the Guests footer (issue_4830_event_guest_capacity) counts by the
--         same rule and agrees with the roster's summary.guests
--   P-08  production's flags before the GA migration: a dark brand keeps the
--         legacy screen and footer; the QA brand reads, cannot export
--   P-07  the #4843 live case: a refunded cash door sale (2 used tickets)
--         plus 2 guest-list guests is 2 guests everywhere
--   P-05  export rows (decision 1a): every rostered guest is in the file,
--         contact only for a linked person with an exportable contact,
--         the omitted count is true (0) and returned with the finished job,
--         the export follows the day chip; worker columns, "All 2 dates",
--         en-GB day labels, "Cash", status words
\set ON_ERROR_STOP on

-------------------------------------------------------------------------------
-- P-00 (outside any transaction): second runs are refused whole.
-------------------------------------------------------------------------------
CREATE TEMP TABLE t3281p_md5 AS
SELECT s AS sig, md5(pg_get_functiondef(s::regprocedure)) AS def_md5
  FROM unnest(ARRAY[
    'public.biz_guest_roster_project(uuid)',
    'public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)',
    'public.biz_offering_guest_roster_export_rows(uuid)',
    'public.biz_guest_roster_rollout(uuid)',
    'public.issue_3281_roster_order_facts(uuid)',
    'public.issue_3281_roster_day_labels(uuid)',
    'public.issue_4830_event_guest_capacity(uuid)',
    'public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)',
    'public.biz_get_brand_people_export_job(uuid)',
    'public.issue_3281_roster_export_matches(uuid)',
    'public.issue_3281_roster_export_omitted(uuid)']) s;
-- The drift guard alone (read from the migration file) names the moved body.
\set t3281p_drift `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290111043281_issue_3281_roster_parity.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3281p_drift
\set ON_ERROR_STOP on
SELECT set_config('t3281p.last_error', :'LAST_ERROR_MESSAGE', false);
-- The whole file: refused, and a grant it would revoke survives (atomic).
GRANT EXECUTE ON FUNCTION public.issue_3281_roster_order_facts(uuid) TO authenticated;
\set ON_ERROR_STOP off
\ir ../20290111043281_issue_3281_roster_parity.sql
\set ON_ERROR_STOP on
DO $p00$
BEGIN
  IF current_setting('t3281p.last_error') NOT LIKE 'issue #3281 roster parity drift: public.biz_guest_roster_project(uuid) expected 070083313332f58596539309dab2864f, got %' THEN
    RAISE EXCEPTION 'P-00 FAIL: second parity run was not refused by the drift guard: %', current_setting('t3281p.last_error');
  END IF;
  IF EXISTS (SELECT 1 FROM t3281p_md5 t WHERE md5(pg_get_functiondef(t.sig::regprocedure)) IS DISTINCT FROM t.def_md5) THEN
    RAISE EXCEPTION 'P-00 FAIL: a refused second run changed a definition';
  END IF;
  IF NOT has_function_privilege('authenticated','public.issue_3281_roster_order_facts(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'P-00 FAIL: a refused second run still revoked a grant (not atomic)';
  END IF;
END;
$p00$;
REVOKE EXECUTE ON FUNCTION public.issue_3281_roster_order_facts(uuid) FROM authenticated;
\set t3281p_ga_drift `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290112003281_issue_3281_guest_roster_ga.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3281p_ga_drift
\set ON_ERROR_STOP on
SELECT set_config('t3281p.last_error', :'LAST_ERROR_MESSAGE', false);
\set ON_ERROR_STOP off
\ir ../20290112003281_issue_3281_guest_roster_ga.sql
\set ON_ERROR_STOP on
DO $p00b$
BEGIN
  IF current_setting('t3281p.last_error') <> 'issue_3281_roster_ga_rollout_body_drift' THEN
    RAISE EXCEPTION 'P-00 FAIL: second GA run was not refused by its drift guard: %', current_setting('t3281p.last_error');
  END IF;
  IF (SELECT def_md5 FROM t3281p_md5 WHERE sig='public.biz_guest_roster_rollout(uuid)')
     IS DISTINCT FROM md5(pg_get_functiondef('public.biz_guest_roster_rollout(uuid)'::regprocedure)) THEN
    RAISE EXCEPTION 'P-00 FAIL: a refused GA run changed the rollout';
  END IF;
  RAISE NOTICE 'P-00 PASS: both migrations refuse a second run whole';
END;
$p00b$;
DROP TABLE t3281p_md5;

BEGIN;

-------------------------------------------------------------------------------
-- P-01 helpers are private to the roster functions' owner.
-------------------------------------------------------------------------------
DO $p01$
DECLARE v_helper regprocedure; v_owner oid;
BEGIN
  SELECT p.proowner INTO v_owner FROM pg_proc p
   WHERE p.oid='public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure;
  FOREACH v_helper IN ARRAY ARRAY['public.issue_3281_roster_order_facts(uuid)',
      'public.issue_3281_roster_day_labels(uuid)']::regprocedure[] LOOP
    IF has_function_privilege('anon',v_helper,'EXECUTE') OR has_function_privilege('authenticated',v_helper,'EXECUTE')
       OR has_function_privilege('service_role',v_helper,'EXECUTE')
       OR NOT has_function_privilege(v_owner,v_helper,'EXECUTE') THEN
      RAISE EXCEPTION 'P-01 FAIL: % grants drifted',v_helper;
    END IF;
    IF (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_helper) THEN
      RAISE EXCEPTION 'P-01 FAIL: % is a definer',v_helper;
    END IF;
  END LOOP;
  IF has_function_privilege('anon','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.biz_guest_roster_rollout(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.biz_guest_roster_rollout(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'P-01 FAIL: roster grants drifted';
  END IF;
  RAISE NOTICE 'P-01 PASS: helpers private, roster grants kept';
END;
$p01$;

-------------------------------------------------------------------------------
-- Fixture: three brands (GA default, explicit dark, deleted), one two-day
-- event on the GA brand.
-------------------------------------------------------------------------------
INSERT INTO auth.users(id) VALUES ('32820000-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES ('32820000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at,deleted_at) VALUES
  ('32820000-0000-4000-8000-000000000010','32820000-0000-4000-8000-000000000001','Issue 3281 GA','issue-3281-ga','GBP',now(),now(),NULL),
  ('32820000-0000-4000-8000-000000000011','32820000-0000-4000-8000-000000000001','Issue 3281 Dark','issue-3281-dark','GBP',now(),now(),NULL),
  ('32820000-0000-4000-8000-000000000012','32820000-0000-4000-8000-000000000001','Issue 3281 Gone','issue-3281-gone','GBP',now(),now(),now());
DELETE FROM public.guest_roster_brand_rollouts WHERE brand_id IN (
  '32820000-0000-4000-8000-000000000010','32820000-0000-4000-8000-000000000011','32820000-0000-4000-8000-000000000012');
INSERT INTO public.guest_roster_brand_rollouts(brand_id,phase) VALUES ('32820000-0000-4000-8000-000000000011','dark');

-------------------------------------------------------------------------------
-- GA-1 rollout default.
-------------------------------------------------------------------------------
DO $ga1$
DECLARE v jsonb;
BEGIN
  UPDATE public.feature_flags SET is_enabled=false WHERE flag_key IN ('guest_roster_read_enabled',
    'guest_roster_single_actions_enabled','guest_roster_bulk_actions_enabled','guest_roster_export_enabled');
  v:=public.biz_guest_roster_rollout('32820000-0000-4000-8000-000000000010');
  IF v->>'phase'<>'ga' OR (v->>'readEnabled')::boolean OR (v->>'exportEnabled')::boolean THEN
    RAISE EXCEPTION 'GA-1 FAIL: no row with flags off should be ga and closed: %',v;
  END IF;
  UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('guest_roster_read_enabled',
    'guest_roster_single_actions_enabled','guest_roster_bulk_actions_enabled','guest_roster_export_enabled');
  v:=public.biz_guest_roster_rollout('32820000-0000-4000-8000-000000000010');
  IF v IS DISTINCT FROM '{"phase":"ga","readEnabled":true,"singleActionsEnabled":true,"bulkActionsEnabled":true,"exportEnabled":true}'::jsonb THEN
    RAISE EXCEPTION 'GA-1 FAIL: no row with flags on: %',v;
  END IF;
  v:=public.biz_guest_roster_rollout('32820000-0000-4000-8000-000000000011');
  IF v->>'phase'<>'dark' OR (v->>'readEnabled')::boolean THEN RAISE EXCEPTION 'GA-1 FAIL: explicit dark did not win: %',v; END IF;
  v:=public.biz_guest_roster_rollout('32820000-0000-4000-8000-000000000012');
  IF v->>'phase'<>'dark' OR (v->>'readEnabled')::boolean THEN RAISE EXCEPTION 'GA-1 FAIL: deleted brand: %',v; END IF;
  v:=public.biz_guest_roster_rollout('32820000-0000-4000-8000-0000000000ff');
  IF v->>'phase'<>'dark' THEN RAISE EXCEPTION 'GA-1 FAIL: unknown brand: %',v; END IF;
  RAISE NOTICE 'GA-1 PASS: no row is ga, an explicit dark wins, deleted and unknown are dark';
END;
$ga1$;

INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
  timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme,created_at,updated_at)
VALUES ('32820000-0000-4000-8000-000000000021','32820000-0000-4000-8000-000000000010',
  '32820000-0000-4000-8000-000000000001','rsvp','Issue 3281 Two Days','issue-3281-two-days',
  'scheduled','public','GBP','Europe/London','{}','auto',false,'{}',now(),now());
UPDATE public.brand_team_members SET mingla_tos_version_accepted='1.0',mingla_tos_accepted_at=now()
WHERE brand_id='32820000-0000-4000-8000-000000000010';
DELETE FROM public.event_dates WHERE event_id='32820000-0000-4000-8000-000000000021';
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master) VALUES
  ('32820000-0000-4000-8000-0000000000d1','32820000-0000-4000-8000-000000000021','2026-09-12T18:00:00Z','2026-09-12T23:00:00Z','Europe/London',true),
  ('32820000-0000-4000-8000-0000000000d2','32820000-0000-4000-8000-000000000021','2026-09-13T18:00:00Z','2026-09-13T23:00:00Z','Bogus/Zone',false);
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_unlimited) VALUES
  ('32820000-0000-4000-8000-000000000031','32820000-0000-4000-8000-000000000021','General',1000,'GBP',true);

CREATE FUNCTION pg_temp.t3282_order(p_id uuid,p_name text,p_status text,p_days uuid[],p_door text DEFAULT NULL,
  p_tickets integer DEFAULT 1,p_ticket_status text DEFAULT 'valid')
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE i integer; v_ticket uuid;
BEGIN
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_name,buyer_phone_e164,total_cents,currency,payment_status,source,door_payment_method)
  VALUES (p_id,'32820000-0000-4000-8000-000000000021',
    CASE WHEN p_name IS NULL THEN NULL ELSE lower(replace(p_name,' ','.'))||'@example.test' END,p_name,
    CASE WHEN p_door IS NULL THEN '+447700903281' END,
    1000,'GBP',p_status,CASE WHEN p_door IS NULL THEN 'online_checkout' ELSE 'door_sale' END,p_door);
  FOR i IN 1..p_tickets LOOP
    v_ticket:=gen_random_uuid();
    INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,qr_code,status,used_at)
    VALUES (v_ticket,p_id,'32820000-0000-4000-8000-000000000031','32820000-0000-4000-8000-000000000021',
      COALESCE(p_name,'Walk-up'),'qr-3282-'||v_ticket::text,p_ticket_status,
      CASE WHEN p_ticket_status='used' THEN now() END);
    INSERT INTO public.ticket_event_dates(ticket_id,event_date_id) SELECT v_ticket,d FROM unnest(p_days) d;
  END LOOP;
END;
$fn$;

--  A  online, day 1 only          B  online, both days, 2 passes
--  C  online, no day (any day)    W  cash door sale, no name, day 2, used
--  R  refunded online, day 1      Q  pending online, day 2
--  X  REFUNDED cash door sale whose 3 tickets were left valid/used (the
--     production finding on #3281; the door refund path is #4271's)
--  T  online, day 1, its one ticket transferred: a guest by the count rule,
--     transfer history on its row (#873)
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000101','Ann Dayone','paid',ARRAY['32820000-0000-4000-8000-0000000000d1']::uuid[]);
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000102','Ben Bothdays','paid',
  ARRAY['32820000-0000-4000-8000-0000000000d1','32820000-0000-4000-8000-0000000000d2']::uuid[],NULL,2);
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000103','Cat Anyday','paid','{}'::uuid[]);
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000104',NULL,'paid',ARRAY['32820000-0000-4000-8000-0000000000d2']::uuid[],'cash',1,'used');
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000105','Rex Refunded','refunded',ARRAY['32820000-0000-4000-8000-0000000000d1']::uuid[],NULL,1,'refunded');
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000106','Quin Pending','pending',ARRAY['32820000-0000-4000-8000-0000000000d2']::uuid[],NULL,1,'valid');
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000107','Xia Doorrefund','refunded',ARRAY['32820000-0000-4000-8000-0000000000d2']::uuid[],'cash',2,'used');
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000108',NULL,'refunded',ARRAY['32820000-0000-4000-8000-0000000000d2']::uuid[],'manual',1,'valid');
SELECT pg_temp.t3282_order('32820000-0000-4000-8000-000000000109','Tia Transfer','paid',ARRAY['32820000-0000-4000-8000-0000000000d1']::uuid[],NULL,1,'transferred');

-- #4830: Ann's order gains the offer's free line, its ticket outside capacity.
INSERT INTO public.order_line_items(id,order_id,ticket_type_id,quantity,unit_price_cents,total_cents) VALUES
  ('32820000-0000-4000-8000-000000000201','32820000-0000-4000-8000-000000000101','32820000-0000-4000-8000-000000000031',1,1000,1000);
INSERT INTO public.brand_discounts(id,brand_id,kind,name,value_type,scope_kind,created_by,buy_qty,get_qty,combines_with,
  combine_with_sale_price,combine_with_codes,combine_with_automatic,free_counts_toward_capacity,near_full_behaviour)
VALUES ('32820000-0000-4000-8000-000000000210','32820000-0000-4000-8000-000000000010','buy_x_get_y','Bring a friend',
  'free_units','items','32820000-0000-4000-8000-000000000001',1,1,'any',true,true,true,false,'allow_paid');
INSERT INTO public.order_line_items(id,order_id,ticket_type_id,quantity,unit_price_cents,total_cents,free_with_line_item_id,offer_discount_id) VALUES
  ('32820000-0000-4000-8000-000000000202','32820000-0000-4000-8000-000000000101','32820000-0000-4000-8000-000000000031',1,0,0,
   '32820000-0000-4000-8000-000000000201','32820000-0000-4000-8000-000000000210');
INSERT INTO public.tickets(id,order_id,order_line_item_id,ticket_type_id,event_id,attendee_name,qr_code,status,outside_capacity)
VALUES ('32820000-0000-4000-8000-000000000301','32820000-0000-4000-8000-000000000101','32820000-0000-4000-8000-000000000202',
  '32820000-0000-4000-8000-000000000031','32820000-0000-4000-8000-000000000021','Ann Dayone','qr-3282-free','valid',true);
INSERT INTO public.ticket_event_dates(ticket_id,event_date_id) VALUES
  ('32820000-0000-4000-8000-000000000301','32820000-0000-4000-8000-0000000000d1');

-- Ben is a linked, exportable person; everyone else stays unlinked.
INSERT INTO public.brand_people(id,brand_id,display_name) VALUES
  ('32820000-0000-4000-8000-000000000501','32820000-0000-4000-8000-000000000010','Ben Bothdays');
INSERT INTO public.brand_person_contact_methods(id,brand_id,brand_person_id,channel,normalized_value,
  provenance_scope,is_exportable,suppression_eligible,is_primary) VALUES
  ('32820000-0000-4000-8000-000000000511','32820000-0000-4000-8000-000000000010','32820000-0000-4000-8000-000000000501',
   'email','ben.bothdays@example.test','brand_owned',true,true,true);
INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,source_occurred_at)
VALUES ('32820000-0000-4000-8000-000000000010','32820000-0000-4000-8000-000000000501','order',
  '32820000-0000-4000-8000-000000000102','manual_resolution',now());

SELECT set_config('request.jwt.claim.sub','32820000-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claims','{"sub":"32820000-0000-4000-8000-000000000001","role":"authenticated"}',true);

CREATE FUNCTION pg_temp.t3282_rows(p_filter text) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT COALESCE(jsonb_object_agg(x->>'rosterKey',x),'{}'::jsonb)
  FROM jsonb_array_elements(public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021',p_filter,NULL,'name_asc',NULL,100)->'rows') x
$fn$;
CREATE FUNCTION pg_temp.t3282_names(p_filter text) RETURNS text[] LANGUAGE sql AS $fn$
  SELECT COALESCE(array_agg(x->>'displayName' ORDER BY n),'{}')
  FROM jsonb_array_elements(public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021',p_filter,NULL,'name_asc',NULL,100)->'rows')
    WITH ORDINALITY a(x,n)
$fn$;

-------------------------------------------------------------------------------
-- P-02 door sales and unlinked commerce.
-------------------------------------------------------------------------------
DO $p02$
DECLARE v jsonb; r jsonb; s jsonb;
BEGIN
  v:=pg_temp.t3282_rows('all');
  r:=v->'order:32820000-0000-4000-8000-000000000104';
  IF r IS NULL OR r->>'displayName'<>'Walk-up' OR r->>'primaryStatus'<>'bought_ticket'
     OR r->'paymentMethods'<>'["cash"]'::jsonb OR NOT (r->>'checkedIn')::boolean
     OR (r->'party'->>'checkedIn')::integer<>1 OR (r->'party'->>'activeTickets')::integer<>1 THEN
    RAISE EXCEPTION 'P-02 FAIL: the cash door sale row: %',r;
  END IF;
  IF v->'order:32820000-0000-4000-8000-000000000105'->>'primaryStatus'<>'refunded' THEN
    RAISE EXCEPTION 'P-02 FAIL: refunded unlinked order: %',v->'order:32820000-0000-4000-8000-000000000105';
  END IF;
  IF v->'order:32820000-0000-4000-8000-000000000106'->>'primaryStatus'<>'unlinked_guest' THEN
    RAISE EXCEPTION 'P-02 FAIL: pending unlinked order: %',v->'order:32820000-0000-4000-8000-000000000106';
  END IF;
  IF v->'order:32820000-0000-4000-8000-000000000103'->'paymentMethods'<>'[]'::jsonb THEN
    RAISE EXCEPTION 'P-02 FAIL: an online row has a payment method';
  END IF;
  s:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'name_asc',NULL,100)->'summary';
  -- Confirmed: Ann, Ben, Cat and the walk-up; never the refunds (Rex, the two
  -- refunded door sales), the pending order or Tia's transfer history.
  IF (s->>'all')::integer<>9 OR (s->>'confirmed')::integer<>4 THEN
    RAISE EXCEPTION 'P-02 FAIL: summary %',s;
  END IF;
  -- The guest-count rule: live tickets on paid orders. Ann 2 (one free) +
  -- Ben 2 + Cat 1 + walk-up 1 + Tia 1 = 7. The refunded door sales' 3
  -- tickets left valid/used never count; neither does the pending order.
  IF (s->>'guests')::integer<>7 THEN RAISE EXCEPTION 'P-02 FAIL: guests %',s; END IF;
  -- The refunded door sales: refunded, nothing active, nobody checked in.
  FOREACH r IN ARRAY ARRAY[v->'order:32820000-0000-4000-8000-000000000107',v->'order:32820000-0000-4000-8000-000000000108'] LOOP
    IF r->>'primaryStatus'<>'refunded' OR (r->'party'->>'activeTickets')::integer<>0
       OR (r->'party'->>'checkedIn')::integer<>0 OR (r->>'checkedIn')::boolean THEN
      RAISE EXCEPTION 'P-02 FAIL: a refunded door sale still counts: %',r;
    END IF;
  END LOOP;
  IF v->'order:32820000-0000-4000-8000-000000000108'->>'displayName'<>'Walk-up' THEN
    RAISE EXCEPTION 'P-02 FAIL: a nameless manual door sale';
  END IF;
  r:=v->'order:32820000-0000-4000-8000-000000000109';
  IF r->>'primaryStatus'<>'transferred' OR (r->'party'->>'transferredTickets')::integer<>1 THEN
    RAISE EXCEPTION 'P-02 FAIL: a transferred ticket keeps its #873 transfer history: %',r;
  END IF;
  IF NOT ('Walk-up'=ANY(pg_temp.t3282_names('confirmed'))) THEN
    RAISE EXCEPTION 'P-02 FAIL: the walk-up is not under Confirmed';
  END IF;
  IF pg_temp.t3282_names('all') IS DISTINCT FROM pg_temp.t3282_names('all') THEN RAISE EXCEPTION 'unstable'; END IF;
  RAISE NOTICE 'P-02 PASS: door sales are confirmed walk-ups with their method; unlinked orders read their commerce';
END;
$p02$;

-------------------------------------------------------------------------------
-- P-03 #4830 free tickets still show and count.
-------------------------------------------------------------------------------
DO $p03$
DECLARE r jsonb;
BEGIN
  r:=pg_temp.t3282_rows('all')->'order:32820000-0000-4000-8000-000000000101';
  IF r IS NULL OR r->>'primaryStatus'<>'bought_ticket' OR (r->'party'->>'activeTickets')::integer<>2 THEN
    RAISE EXCEPTION 'P-03 FAIL: the order with a free, outside-capacity ticket: %',r;
  END IF;
  RAISE NOTICE 'P-03 PASS: free tickets still on the roster';
END;
$p03$;

-------------------------------------------------------------------------------
-- P-04 days.
-------------------------------------------------------------------------------
DO $p04$
DECLARE v jsonb; s jsonb; c jsonb; p1 jsonb; p2 jsonb; v_err text; v_state text; v_walk text[]:='{}';
BEGIN
  v:=pg_temp.t3282_rows('all');
  IF v->'person:32820000-0000-4000-8000-000000000501'->'eventDateIds'
       <>'["32820000-0000-4000-8000-0000000000d1","32820000-0000-4000-8000-0000000000d2"]'::jsonb
     OR v->'order:32820000-0000-4000-8000-000000000101'->'eventDateIds'<>'["32820000-0000-4000-8000-0000000000d1"]'::jsonb
     OR v->'order:32820000-0000-4000-8000-000000000103'->'eventDateIds'<>'[]'::jsonb
     OR v->'order:32820000-0000-4000-8000-000000000104'->'eventDateIds'<>'["32820000-0000-4000-8000-0000000000d2"]'::jsonb THEN
    RAISE EXCEPTION 'P-04 FAIL: eventDateIds %',v;
  END IF;
  -- Day 1: Ann, Ben, Cat (any day), Rex, Tia. Not Quin or the door sales (day 2).
  IF pg_temp.t3282_names('all|day=32820000-0000-4000-8000-0000000000d1')
     IS DISTINCT FROM ARRAY['Ann Dayone','Ben Bothdays','Cat Anyday','Rex Refunded','Tia Transfer'] THEN
    RAISE EXCEPTION 'P-04 FAIL: day 1 %',pg_temp.t3282_names('all|day=32820000-0000-4000-8000-0000000000d1');
  END IF;
  IF pg_temp.t3282_names('all|day=32820000-0000-4000-8000-0000000000d2')
     IS DISTINCT FROM ARRAY['Ben Bothdays','Cat Anyday','Quin Pending','Walk-up','Walk-up','Xia Doorrefund'] THEN
    RAISE EXCEPTION 'P-04 FAIL: day 2 %',pg_temp.t3282_names('all|day=32820000-0000-4000-8000-0000000000d2');
  END IF;
  IF pg_temp.t3282_names('confirmed|day=32820000-0000-4000-8000-0000000000d2')
     IS DISTINCT FROM ARRAY['Ben Bothdays','Cat Anyday','Walk-up'] THEN
    RAISE EXCEPTION 'P-04 FAIL: confirmed on day 2 %',pg_temp.t3282_names('confirmed|day=32820000-0000-4000-8000-0000000000d2');
  END IF;
  -- Guests per day, by the guest-count rule: day 1 = Ann 2 (one free) + Ben 2
  -- + Cat 1 (no day) + Tia 1; day 2 = Ben 2 + Cat 1 + the walk-up 1. Never
  -- Quin (pending) or the refunded door sales.
  s:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'name_asc',NULL,100)->'summary'->'days';
  IF s IS DISTINCT FROM '{"32820000-0000-4000-8000-0000000000d1":6,"32820000-0000-4000-8000-0000000000d2":4}'::jsonb THEN
    RAISE EXCEPTION 'P-04 FAIL: day counts %',s;
  END IF;
  -- Refused shapes.
  FOR v_err IN SELECT unnest(ARRAY['all|day=','all|day=nope','all|day=32820000-0000-4000-8000-0000000000D1',
      'bogus|day=32820000-0000-4000-8000-0000000000d1','all|day=32820000-0000-4000-8000-0000000000d1|x',
      'all|day=32820000-0000-4000-8000-0000000000ff','all|week=32820000-0000-4000-8000-0000000000d1']) LOOP
    BEGIN
      PERFORM public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021',v_err,NULL,'name_asc',NULL,10);
      RAISE EXCEPTION 'P-04 FAIL: % was accepted',v_err;
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  -- Paging under a day equals one page.
  c:=NULL;
  LOOP
    p1:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all|day=32820000-0000-4000-8000-0000000000d1',NULL,'name_asc',c,2);
    v_walk:=v_walk||ARRAY(SELECT x->>'displayName' FROM jsonb_array_elements(p1->'rows') WITH ORDINALITY a(x,n) ORDER BY n);
    c:=p1->'nextCursor';
    EXIT WHEN c IS NULL OR c='null'::jsonb;
  END LOOP;
  IF v_walk IS DISTINCT FROM ARRAY['Ann Dayone','Ben Bothdays','Cat Anyday','Rex Refunded','Tia Transfer'] THEN
    RAISE EXCEPTION 'P-04 FAIL: paged day walk %',v_walk;
  END IF;
  -- A day 1 cursor is stale on day 2 and on every day.
  p1:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all|day=32820000-0000-4000-8000-0000000000d1',NULL,'name_asc',NULL,1);
  FOREACH v_err IN ARRAY ARRAY['all|day=32820000-0000-4000-8000-0000000000d2','all'] LOOP
    BEGIN
      PERFORM public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021',v_err,NULL,'name_asc',p1->'nextCursor',1);
      RAISE EXCEPTION 'P-04 FAIL: a day 1 cursor resumed under %',v_err;
    EXCEPTION WHEN SQLSTATE 'PT409' THEN
      GET STACKED DIAGNOSTICS v_state=MESSAGE_TEXT;
      IF v_state<>'guest_roster_cursor_stale' THEN RAISE; END IF;
    END;
  END LOOP;
  p2:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all|day=32820000-0000-4000-8000-0000000000d1',NULL,'name_asc',p1->'nextCursor',1);
  IF p2->'rows'->0->>'displayName'<>'Ben Bothdays' THEN RAISE EXCEPTION 'P-04 FAIL: same-day resume %',p2; END IF;
  RAISE NOTICE 'P-04 PASS: the legacy day rule, refused shapes, paging, cursors and counts';
END;
$p04$;

-------------------------------------------------------------------------------
-- P-05 export rows (Seth, decision 1a; tester P0-1, P2-1).
-------------------------------------------------------------------------------
DO $p05$
DECLARE v_job uuid; v_day_job uuid; v jsonb; v_keys text[]; v_omitted integer; v_status jsonb;
BEGIN
  v_job:=(public.biz_export_brand_people('offering_guest_roster','32820000-0000-4000-8000-000000000021','all',NULL,
    'name_asc','{}'::jsonb,'32820000-0000-4000-8000-000000000901'::uuid,NULL)->>'jobId')::uuid;
  -- Everyone on the roster is in the file: the linked person, the unlinked
  -- buyers and both door sales, and nobody is left out.
  SELECT jsonb_agg(r.row_data) INTO v FROM public.biz_offering_guest_roster_export_rows(v_job) r;
  IF jsonb_array_length(v)<>9 THEN RAISE EXCEPTION 'P-05 FAIL: export rows %',v; END IF;
  v_omitted:=public.issue_3281_roster_export_omitted(v_job);
  IF v_omitted<>0 THEN RAISE EXCEPTION 'P-05 FAIL: omitted % with everyone exported',v_omitted; END IF;
  -- Contact only for the linked person with a brand-owned exportable contact.
  IF (SELECT count(*) FROM jsonb_array_elements(v) x WHERE x->>'contact' IS NOT NULL)<>1
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) x
       WHERE x->>'name'='Ben Bothdays' AND x->>'contact'='ben.bothdays@example.test') THEN
    RAISE EXCEPTION 'P-05 FAIL: a contact for a guest with no record, or Ben''s missing: %',v;
  END IF;
  SELECT jsonb_object_agg(x->>'name'||COALESCE(':'||(x->>'paymentMethod'),''),x) INTO v FROM jsonb_array_elements(v) x;
  IF v->'Ben Bothdays:' IS DISTINCT FROM jsonb_build_object(
      'personId','32820000-0000-4000-8000-000000000501','name','Ben Bothdays','contact','ben.bothdays@example.test',
      'status','Bought ticket','invitation','','partySize',2,'tickets',2,'checkedIn',0,'paymentMethod','',
      'bookedStart','','day','All 2 dates','free',0,'outsideCapacity',0,'lastActivityAt',v->'Ben Bothdays:'->'lastActivityAt') THEN
    RAISE EXCEPTION 'P-05 FAIL: Ben %',v->'Ben Bothdays:';
  END IF;
  IF v->'Walk-up:Cash'->>'contact' IS NOT NULL OR v->'Walk-up:Cash'->>'status'<>'Bought ticket'
     OR v->'Walk-up:Cash'->>'day'<>'Sun 13 Sept' OR v->'Walk-up:Cash'->>'checkedIn'<>'1'
     OR v->'Walk-up:Manual'->>'status'<>'Refunded' OR v->'Walk-up:Manual'->>'checkedIn'<>'0'
     OR v->'Ann Dayone:'->>'day'<>'Sat 12 Sept' OR v->'Ann Dayone:'->>'tickets'<>'2'
     OR v->'Ann Dayone:'->>'free'<>'1' OR v->'Ann Dayone:'->>'outsideCapacity'<>'1'
     OR v->'Ann Dayone:'->>'personId' IS NOT NULL THEN
    RAISE EXCEPTION 'P-05 FAIL: unlinked rows %',v;
  END IF;
  SELECT array_agg(DISTINCT k ORDER BY k) INTO v_keys FROM jsonb_each(v) e, jsonb_object_keys(e.value) k;
  IF v_keys IS DISTINCT FROM ARRAY['bookedStart','checkedIn','contact','day','free','invitation','lastActivityAt',
      'name','outsideCapacity','partySize','paymentMethod','personId','status','tickets'] THEN
    RAISE EXCEPTION 'P-05 FAIL: keys the worker does not take: %',v_keys;
  END IF;
  IF (SELECT array_agg(label ORDER BY ord) FROM public.issue_3281_roster_day_labels('32820000-0000-4000-8000-000000000021'))
     IS DISTINCT FROM ARRAY['Sat 12 Sept','Sun 13 Sept'] THEN
    RAISE EXCEPTION 'P-05 FAIL: day labels';
  END IF;
  -- The export follows the day chip (tester P2-1): day 2 only, by the list's rule.
  v_day_job:=(public.biz_export_brand_people('offering_guest_roster','32820000-0000-4000-8000-000000000021',
    'all|day=32820000-0000-4000-8000-0000000000d2',NULL,'name_asc','{}'::jsonb,
    '32820000-0000-4000-8000-000000000902'::uuid,NULL)->>'jobId')::uuid;
  IF (SELECT array_agg(r.row_data->>'name' ORDER BY r.row_data->>'name') FROM public.biz_offering_guest_roster_export_rows(v_day_job) r)
     IS DISTINCT FROM ARRAY['Ben Bothdays','Cat Anyday','Quin Pending','Walk-up','Walk-up','Xia Doorrefund']
     OR public.issue_3281_roster_export_omitted(v_day_job)<>0 THEN
    RAISE EXCEPTION 'P-05 FAIL: day 2 export %',(SELECT array_agg(r.row_data->>'name') FROM public.biz_offering_guest_roster_export_rows(v_day_job) r);
  END IF;
  IF (SELECT filter_json->>'filter' FROM public.brand_people_export_jobs WHERE id=v_day_job)<>'all|day=32820000-0000-4000-8000-0000000000d2' THEN
    RAISE EXCEPTION 'P-05 FAIL: the day is not in the job''s filter';
  END IF;
  -- A day of another event, or a malformed day, is refused; the brand book takes no day.
  FOR v_status IN SELECT to_jsonb(x) FROM unnest(ARRAY['all|day=32820000-0000-4000-8000-0000000000ff','all|day=nope',
      'all|week=32820000-0000-4000-8000-0000000000d2']) x LOOP
    BEGIN
      PERFORM public.biz_export_brand_people('offering_guest_roster','32820000-0000-4000-8000-000000000021',v_status#>>'{}',NULL,
        'name_asc','{}'::jsonb,gen_random_uuid(),NULL);
      RAISE EXCEPTION 'P-05 FAIL: % accepted',v_status;
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM public.biz_export_brand_people('brand_book',NULL,'all|day=32820000-0000-4000-8000-0000000000d2',NULL,
      'name_asc','{}'::jsonb,gen_random_uuid(),'32820000-0000-4000-8000-000000000010');
    RAISE EXCEPTION 'P-05 FAIL: the brand book took a day';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  -- The Host reads the omitted count back with the finished job.
  v_status:=public.biz_get_brand_people_export_job(v_job);
  IF NOT (v_status ? 'omittedPersonCount') OR v_status->'omittedPersonCount'<>'null'::jsonb THEN
    RAISE EXCEPTION 'P-05 FAIL: a job not yet ready reports an omitted count: %',v_status;
  END IF;
  UPDATE public.brand_people_export_jobs SET status='ready',storage_path='brand/x/'||v_job::text||'.csv',
    row_count=9,omitted_person_count=2,expires_at=now()+interval '1 hour' WHERE id=v_job;
  v_status:=public.biz_get_brand_people_export_job(v_job);
  IF (v_status->>'omittedPersonCount')::integer IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'P-05 FAIL: omitted count not returned: %',v_status;
  END IF;
  RAISE NOTICE 'P-05 PASS: everyone exported, contact only by provenance, omitted counted and returned, the day followed';
END;
$p05$;

-------------------------------------------------------------------------------
-- P-06 the Guests footer follows the guest-count rule (#4830).
-------------------------------------------------------------------------------
DO $p06$
DECLARE v jsonb;
BEGIN
  v:=public.issue_4830_event_guest_capacity('32820000-0000-4000-8000-000000000021');
  -- Ann 2 (one free, outside capacity) + Ben 2 + Cat 1 + walk-up 1 + Tia 1 = 7.
  -- Never the refunded door sales' 3 tickets left valid/used, Rex's refund or
  -- Quin's pending order.
  IF (v->>'guests')::integer<>7 OR (v->>'places_used')::integer<>6
     OR (v->>'free_outside_capacity')::integer<>1 OR (v->>'free_total')::integer<>1 THEN
    RAISE EXCEPTION 'P-06 FAIL: footer %',v;
  END IF;
  IF (v->>'guests')::integer<>(public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'name_asc',NULL,100)->'summary'->>'guests')::integer THEN
    RAISE EXCEPTION 'P-06 FAIL: the footer and the roster summary disagree';
  END IF;
  -- A group ticket admits admits_count people, as the Host's eventGuestCount
  -- (#4830) counts it: Cat's ticket now admits 3, so both rise by 2.
  UPDATE public.tickets SET admits_count=3 WHERE order_id='32820000-0000-4000-8000-000000000103';
  v:=public.issue_4830_event_guest_capacity('32820000-0000-4000-8000-000000000021');
  IF (v->>'guests')::integer<>9
     OR (public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'name_asc',NULL,100)->'summary'->>'guests')::integer<>9
     OR (public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'name_asc',NULL,100)->'summary'->'days'->>'32820000-0000-4000-8000-0000000000d1')::integer<>8 THEN
    RAISE EXCEPTION 'P-06 FAIL: admits_count %',v;
  END IF;
  UPDATE public.tickets SET admits_count=1 WHERE order_id='32820000-0000-4000-8000-000000000103';
  RAISE NOTICE 'P-06 PASS: the footer counts guests by the rule and agrees with the roster';
END;
$p06$;

-------------------------------------------------------------------------------
-- P-07 the live case on #4843 (Harmattan Club "Detty December Weekend"): a
-- refunded cash door sale with 2 used tickets plus 2 guest-list guests is 2
-- guests on the footer, the roster summary and the Host's eventGuestCount.
-------------------------------------------------------------------------------
DO $p07$
DECLARE v jsonb; s jsonb; i integer; v_ticket uuid;
BEGIN
  INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
    timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme,created_at,updated_at)
  VALUES ('32820000-0000-4000-8000-000000000022','32820000-0000-4000-8000-000000000010',
    '32820000-0000-4000-8000-000000000001','rsvp','Issue 3281 Detty','issue-3281-detty',
    'scheduled','public','GBP','Africa/Lagos','{}','auto',false,'{}',now(),now());
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_unlimited) VALUES
    ('32820000-0000-4000-8000-000000000032','32820000-0000-4000-8000-000000000022','General',1000,'GBP',true);
  INSERT INTO public.orders(id,event_id,buyer_name,total_cents,currency,payment_status,source,door_payment_method)
  VALUES ('32820000-0000-4000-8000-000000000701','32820000-0000-4000-8000-000000000022',NULL,2000,'GBP','refunded','door_sale','cash');
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_name,buyer_phone_e164,total_cents,currency,payment_status,source,
    payment_method,stripe_application_fee_amount_cents,comp_request_key)
  SELECT ('32820000-0000-4000-8000-00000000070'||n)::uuid,'32820000-0000-4000-8000-000000000022',
    'gl'||n||'@example.test','Guest List '||n,'+447700903281',0,'GBP','paid','comp','free',0,gen_random_uuid()
  FROM generate_series(2,3) n;
  FOR i IN 1..2 LOOP
    v_ticket:=gen_random_uuid();
    INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,qr_code,status,used_at)
    VALUES (v_ticket,'32820000-0000-4000-8000-000000000701','32820000-0000-4000-8000-000000000032',
      '32820000-0000-4000-8000-000000000022','Walk-up','qr-3282-dd-'||v_ticket::text,'used',now());
  END LOOP;
  INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,qr_code,status)
  SELECT gen_random_uuid(),('32820000-0000-4000-8000-00000000070'||n)::uuid,'32820000-0000-4000-8000-000000000032',
    '32820000-0000-4000-8000-000000000022','Guest List '||n,'qr-3282-gl-'||n,'valid'
  FROM generate_series(2,3) n;
  v:=public.issue_4830_event_guest_capacity('32820000-0000-4000-8000-000000000022');
  s:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000022','all',NULL,'name_asc',NULL,100)->'summary';
  IF (v->>'guests')::integer<>2 OR (s->>'guests')::integer<>2 OR (s->>'confirmed')::integer<>2 THEN
    RAISE EXCEPTION 'P-07 FAIL: footer % summary %',v,s;
  END IF;
  RAISE NOTICE 'P-07 PASS: the #4843 live case counts 2 guests everywhere';
END;
$p07$;

-------------------------------------------------------------------------------
-- P-08 20290111043281 before 20290112003281 (tester P1-1): production's
-- flags today (read on; single, bulk and export off). A dark brand keeps the
-- legacy screen (access off, the roster refuses), its Guests footer still
-- works; the internal QA brand (internal_read) reads the roster through the
-- call today's Host builds make, and cannot export.
-------------------------------------------------------------------------------
DO $p08$
DECLARE v jsonb; v_err text;
BEGIN
  UPDATE public.feature_flags SET is_enabled=(flag_key='guest_roster_read_enabled')
  WHERE flag_key IN ('guest_roster_read_enabled','guest_roster_single_actions_enabled',
    'guest_roster_bulk_actions_enabled','guest_roster_export_enabled');
  -- Dark (what every brand is until the GA migration): legacy screen.
  INSERT INTO public.guest_roster_brand_rollouts(brand_id,phase) VALUES ('32820000-0000-4000-8000-000000000010','dark')
  ON CONFLICT (brand_id) DO UPDATE SET phase='dark';
  IF (public.biz_guest_roster_access('32820000-0000-4000-8000-000000000021')->>'enabled')::boolean THEN
    RAISE EXCEPTION 'P-08 FAIL: a dark brand is offered the roster';
  END IF;
  BEGIN
    PERFORM public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'action_priority',NULL,50);
    RAISE EXCEPTION 'P-08 FAIL: a dark brand read the roster';
  EXCEPTION WHEN SQLSTATE '42501' THEN GET STACKED DIAGNOSTICS v_err=MESSAGE_TEXT;
    IF v_err<>'guest_roster_disabled' THEN RAISE; END IF;
  END;
  v:=public.issue_4830_event_guest_capacity('32820000-0000-4000-8000-000000000021');
  IF (v->>'guests')::integer<>7 THEN RAISE EXCEPTION 'P-08 FAIL: the legacy footer on a dark brand %',v; END IF;
  -- The internal QA brand: today's Host call (six arguments, no day).
  UPDATE public.guest_roster_brand_rollouts SET phase='internal_read' WHERE brand_id='32820000-0000-4000-8000-000000000010';
  IF NOT (public.biz_guest_roster_access('32820000-0000-4000-8000-000000000021')->>'enabled')::boolean THEN
    RAISE EXCEPTION 'P-08 FAIL: the QA brand lost the roster';
  END IF;
  v:=public.biz_guest_roster_list('32820000-0000-4000-8000-000000000021','all',NULL,'action_priority',NULL,50);
  IF jsonb_array_length(v->'rows')<>9 OR (v->>'canExport')::boolean OR (v->>'canBulkActions')::boolean
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') x WHERE (x->>'canRemind')::boolean OR (x->>'canRetry')::boolean) THEN
    RAISE EXCEPTION 'P-08 FAIL: the QA brand roster %',v;
  END IF;
  BEGIN
    PERFORM public.biz_export_brand_people('offering_guest_roster','32820000-0000-4000-8000-000000000021','all',NULL,
      'name_asc','{}'::jsonb,gen_random_uuid(),NULL);
    RAISE EXCEPTION 'P-08 FAIL: export while the export flag is off';
  EXCEPTION WHEN SQLSTATE '42501' THEN GET STACKED DIAGNOSTICS v_err=MESSAGE_TEXT;
    IF v_err<>'guest_roster_export_disabled' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'P-08 PASS: with production''s flags a dark brand keeps the legacy screen and the QA brand reads without export';
END;
$p08$;

ROLLBACK;
