\set ON_ERROR_STOP on
-- #4943: brand circle reach invalidation is queued, never written to the
-- shared brand_reach_refresh_state row inside a buyer's or door scanner's
-- transaction; the refresh batch drains the queue and re-dirties once per
-- circuit opening, so the circuit can close again.
-- MINGLA-INVARIANT: I-4943-BR-1 | issue #4943 | The #1777 source trigger only appends to brand_reach_dirty_queue and never writes brand_reach_refresh_state inside the source transaction; the refresh batch is the single writer and re-dirties all live brands once per circuit opening, so the circuit can close.
BEGIN;

INSERT INTO auth.users(id) VALUES
 ('49430000-0000-4000-8000-000000000001'),('49430000-0000-4000-8000-000000000002'),
 ('49430000-0000-4000-8000-000000000003'),('49430000-0000-4000-8000-000000000004');
INSERT INTO public.creator_accounts(id,email) VALUES('49430000-0000-4000-8000-000000000001','owner-4943@example.test');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
 ('49430000-1000-4000-8000-000000000001','49430000-0000-4000-8000-000000000001','Queue Brand One','issue-4943-queue-one','USD',now(),now()),
 ('49430000-1000-4000-8000-000000000002','49430000-0000-4000-8000-000000000001','Queue Brand Two','issue-4943-queue-two','USD',now(),now()),
 ('49430000-1000-4000-8000-000000000003','49430000-0000-4000-8000-000000000001','Queue Brand Three','issue-4943-queue-three','USD',now(),now());
INSERT INTO public.profiles(id,first_name,last_name,display_name,username,active,has_completed_onboarding,visibility_mode) VALUES
 ('49430000-0000-4000-8000-000000000002','Buyer','One','Ignored','buyer-one-4943',true,true,'friends'),
 ('49430000-0000-4000-8000-000000000003','Buyer','Two','Ignored','buyer-two-4943',true,true,'friends'),
 ('49430000-0000-4000-8000-000000000004','Late','Follower','Ignored','late-4943',true,true,'friends');
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430000-0000-4000-8000-000000000002','49430000-1000-4000-8000-000000000001');
INSERT INTO public.events(id,brand_id,title,slug,status,event_type) VALUES
 ('49430000-2000-4000-8000-000000000001','49430000-1000-4000-8000-000000000001','Busy free event','issue-4943-busy','scheduled','event');
INSERT INTO public.ticket_types(id,event_id,name) VALUES('49430000-2100-4000-8000-000000000001','49430000-2000-4000-8000-000000000001','Free');
INSERT INTO public.orders(id,event_id,buyer_user_id,payment_status,source) VALUES
 ('49430000-2200-4000-8000-000000000001','49430000-2000-4000-8000-000000000001','49430000-0000-4000-8000-000000000002','paid','manual_import');
INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,qr_code,status,approval_status) VALUES
 ('49430000-2300-4000-8000-000000000001','49430000-2200-4000-8000-000000000001','49430000-2100-4000-8000-000000000001','49430000-2000-4000-8000-000000000001','4943-q1','valid','auto');

-- Settle: the batch drains the fixture writes and refreshes every scope
-- (flags are off, so scopes settle as disabled). The circuit starts closed.
SELECT public.issue_1777_refresh_brand_reach_batch(20);
SELECT public.issue_1777_refresh_brand_reach_batch(20);
DO $settled$
BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue) THEN RAISE EXCEPTION 'setup: queue not drained'; END IF;
  IF (SELECT circuit_open FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'setup: circuit open'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000001' AND followers_status<>'dirty' AND extended_status<>'dirty') THEN RAISE EXCEPTION 'setup: event brand state row not settled'; END IF;
END;
$settled$;

-- T1: a door scan (ticket UPDATE), a checkout (order INSERT) and a follow
-- each enqueue, and leave the shared state rows byte-for-byte untouched.
CREATE TEMP TABLE t4943_state_before ON COMMIT DROP AS
SELECT s.ctid::text AS row_ctid,to_jsonb(s) AS row_json,s.brand_id FROM public.brand_reach_refresh_state s;

UPDATE public.tickets SET status='used' WHERE id='49430000-2300-4000-8000-000000000001';
DO $t1_scan$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430000-1000-4000-8000-000000000001' AND scope='extended') THEN RAISE EXCEPTION 'T1 FAIL: door scan did not enqueue the brand'; END IF;
END;
$t1_scan$;
INSERT INTO public.orders(id,event_id,buyer_user_id,payment_status,source) VALUES
 ('49430000-2200-4000-8000-000000000002','49430000-2000-4000-8000-000000000001','49430000-0000-4000-8000-000000000003','paid','manual_import');
DO $t1_order$
BEGIN
  IF (SELECT count(*) FROM public.brand_reach_dirty_queue WHERE brand_id='49430000-1000-4000-8000-000000000001' AND scope='extended')<2 THEN RAISE EXCEPTION 'T1 FAIL: checkout did not enqueue the brand'; END IF;
END;
$t1_order$;
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430000-0000-4000-8000-000000000003','49430000-1000-4000-8000-000000000002');
DO $t1_follow$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue WHERE brand_id='49430000-1000-4000-8000-000000000002' AND scope='both') THEN RAISE EXCEPTION 'T1 FAIL: follow did not enqueue the brand'; END IF;
  IF EXISTS(
    SELECT 1 FROM t4943_state_before b
    LEFT JOIN public.brand_reach_refresh_state s ON s.brand_id=b.brand_id
    WHERE s.brand_id IS NULL OR s.ctid::text<>b.row_ctid OR to_jsonb(s)<>b.row_json
  ) OR (SELECT count(*) FROM public.brand_reach_refresh_state)<>(SELECT count(*) FROM t4943_state_before) THEN
    RAISE EXCEPTION 'T1 FAIL: a source write touched brand_reach_refresh_state inside its own transaction';
  END IF;
  IF (SELECT circuit_open FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'T1 FAIL: a source write opened the circuit'; END IF;
END;
$t1_follow$;

-- T2: every non-internal trigger on tickets and orders (including #4931's
-- host sales/RSVP paths and #1770/#0873) is still present and enabled.
DO $t2_triggers$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(x,', ') INTO v_missing FROM unnest(ARRAY[
    'orders.drop_buyer_chat_on_order_change','orders.issue_0873_order_change','orders.issue_1770_order_ingest',
    'orders.issue_1777_orders_source','orders.issue_3872_ticket_referral_finalize','orders.issue_4459_brand_guest_chat_order',
    'orders.issue_4473_share_source_order','orders.issue_4522_refund_payout_sync','orders.trg_biz_trip_order_delete_lock',
    'orders.trg_orders_a4063_owner_and_arm','orders.trg_orders_show_me_as_going_owner_only','orders.trg_orders_show_me_as_going_propagate',
    'orders.trg_orders_ticket_link_from_session','orders.trg_orders_updated_at','orders.trg_stamp_event_pricing_lock',
    'orders.unfinished_checkout_on_paid',
    'tickets.drop_buyer_chat_on_ticket_change','tickets.issue_0873_ticket_change','tickets.issue_1770_ticket_ingest',
    'tickets.issue_1777_tickets_source','tickets.issue_2491_tickets_counters','tickets.issue_3281_pass_has_day',
    'tickets.issue_4063_revoke_offer_on_status','tickets.issue_4624_ticket_discount_return','tickets.issue_4830_outside_capacity_guard',
    'tickets.issue_4830_tickets_free_reconcile','tickets.trg_tickets_consistent_event','tickets.trg_tickets_enforce_update',
    'tickets.trg_waitlist_drain_on_capacity_freed'
  ]) x
  WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal AND t.tgenabled='O'
      AND c.relname||'.'||t.tgname=x
  );
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'T2 FAIL: tickets/orders triggers missing or disabled: %',v_missing; END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE NOT t.tgisinternal AND p.proname='issue_1777_after_source_change' AND (t.tgtype&2)=0)<>13 THEN RAISE EXCEPTION 'T2 FAIL: #1777 source trigger count drifted'; END IF;
END;
$t2_triggers$;

-- T3a: draining marks the queued brands dirty with the queued scope.
CREATE TEMP TABLE t4943_versions ON COMMIT DROP AS
SELECT brand_id,snapshot_version FROM public.brand_reach_refresh_state;
SELECT public.issue_4943_drain_brand_reach_queue(5000);
DO $t3_drain_sources$
BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_dirty_queue) THEN RAISE EXCEPTION 'T3 FAIL: drain left queued rows'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000002' AND followers_status='dirty' AND extended_status='dirty') THEN RAISE EXCEPTION 'T3 FAIL: followed brand not dirty on both scopes'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000001' AND extended_status='dirty') THEN RAISE EXCEPTION 'T3 FAIL: event brand not dirty on extended'; END IF;
END;
$t3_drain_sources$;

-- T3b: scope collapse per brand, unknown brands ignored, one bump per brand.
SELECT public.issue_1777_refresh_brand_reach_batch(20);
DELETE FROM t4943_versions;
INSERT INTO t4943_versions SELECT brand_id,snapshot_version FROM public.brand_reach_refresh_state;
INSERT INTO public.brand_reach_dirty_queue(brand_id,scope) VALUES
 ('49430000-1000-4000-8000-000000000001','extended'),
 ('49430000-1000-4000-8000-000000000002','follower'),('49430000-1000-4000-8000-000000000002','extended'),
 ('49430000-1000-4000-8000-000000000003','follower'),('49430000-1000-4000-8000-000000000003','follower'),
 ('49430000-1000-4000-8000-0000000000ff','both');
DO $t3_collapse$
DECLARE v_taken integer;
BEGIN
  IF EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id IN ('49430000-1000-4000-8000-000000000001','49430000-1000-4000-8000-000000000002','49430000-1000-4000-8000-000000000003') AND (followers_status='dirty' OR extended_status='dirty')) THEN RAISE EXCEPTION 'T3 setup: brands not settled'; END IF;
  v_taken:=public.issue_4943_drain_brand_reach_queue(5000);
  IF v_taken<>6 THEN RAISE EXCEPTION 'T3 FAIL: drained % rows, expected 6',v_taken; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000001' AND extended_status='dirty' AND followers_status<>'dirty') THEN RAISE EXCEPTION 'T3 FAIL: extended-only scope widened or lost'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000002' AND extended_status='dirty' AND followers_status='dirty') THEN RAISE EXCEPTION 'T3 FAIL: follower+extended did not collapse to both'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-000000000003' AND followers_status='dirty' AND extended_status<>'dirty') THEN RAISE EXCEPTION 'T3 FAIL: follower-only scope widened or lost'; END IF;
  IF EXISTS(SELECT 1 FROM public.brand_reach_refresh_state WHERE brand_id='49430000-1000-4000-8000-0000000000ff') THEN RAISE EXCEPTION 'T3 FAIL: unknown brand materialised'; END IF;
  IF EXISTS(
    SELECT 1 FROM public.brand_reach_refresh_state s LEFT JOIN t4943_versions v ON v.brand_id=s.brand_id
    WHERE s.brand_id IN ('49430000-1000-4000-8000-000000000001','49430000-1000-4000-8000-000000000002','49430000-1000-4000-8000-000000000003')
      AND s.snapshot_version<>COALESCE(v.snapshot_version,0)+1
  ) THEN RAISE EXCEPTION 'T3 FAIL: a drained brand was not bumped exactly once'; END IF;
  BEGIN PERFORM public.issue_4943_drain_brand_reach_queue(NULL); RAISE EXCEPTION 'T3 FAIL: NULL drain limit accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'circle_limit_invalid' THEN RAISE; END IF; END;
END;
$t3_collapse$;
SELECT public.issue_1777_refresh_brand_reach_batch(20);

-- T4: with the circuit open, all live brands are re-dirtied once per opening
-- and the circuit closes once every scope has been refreshed. 30 extra brands
-- (66 scopes) need four runs at the limit of 20.
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
SELECT md5('issue-4943-bulk-'||i)::uuid,'49430000-0000-4000-8000-000000000001','Bulk '||i,'issue-4943-bulk-'||i,'USD',now(),now()
FROM generate_series(1,30) i;
DELETE FROM t4943_versions;
INSERT INTO t4943_versions SELECT id,COALESCE(s.snapshot_version,0) FROM public.brands b LEFT JOIN public.brand_reach_refresh_state s ON s.brand_id=b.id WHERE b.deleted_at IS NULL;
UPDATE public.brand_reach_control SET circuit_open=true,opened_at=now()-interval '1 minute',safe_reason_code='authority_unavailable',updated_at=now() WHERE singleton;

SELECT public.issue_1777_refresh_brand_reach_batch(20);
DO $t4_first$
BEGIN
  IF EXISTS(SELECT 1 FROM t4943_versions v LEFT JOIN public.brand_reach_refresh_state s ON s.brand_id=v.brand_id WHERE s.snapshot_version IS DISTINCT FROM v.snapshot_version+1) THEN RAISE EXCEPTION 'T4 FAIL: first open-circuit run did not re-dirty every live brand exactly once'; END IF;
  IF NOT (SELECT circuit_open AND redirtied_for=opened_at FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'T4 FAIL: re-dirty not recorded for this opening'; END IF;
END;
$t4_first$;
SELECT public.issue_1777_refresh_brand_reach_batch(20);
DO $t4_second$
BEGIN
  IF EXISTS(SELECT 1 FROM t4943_versions v JOIN public.brand_reach_refresh_state s ON s.brand_id=v.brand_id WHERE s.snapshot_version<>v.snapshot_version+1) THEN RAISE EXCEPTION 'T4 FAIL: second open-circuit run re-dirtied again (snapshot_version moved twice)'; END IF;
  IF NOT (SELECT circuit_open FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'T4 setup: circuit closed before every scope refreshed'; END IF;
END;
$t4_second$;
SELECT public.issue_1777_refresh_brand_reach_batch(20);
SELECT public.issue_1777_refresh_brand_reach_batch(20);
SELECT public.issue_1777_refresh_brand_reach_batch(20);
DO $t4_closed$
BEGIN
  IF (SELECT circuit_open OR opened_at IS NOT NULL OR redirtied_for IS NOT NULL FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'T4 FAIL: circuit did not close after every scope refreshed'; END IF;
  IF EXISTS(SELECT 1 FROM t4943_versions v JOIN public.brand_reach_refresh_state s ON s.brand_id=v.brand_id WHERE s.snapshot_version<>v.snapshot_version+1) THEN RAISE EXCEPTION 'T4 FAIL: later runs re-dirtied again'; END IF;
END;
$t4_closed$;

-- T5: a genuine failure inside the trigger still opens the circuit, and the
-- source write itself survives.
CREATE OR REPLACE FUNCTION pg_temp.t4943_fail_queue_write() RETURNS trigger LANGUAGE plpgsql AS $fail$ BEGIN RAISE EXCEPTION 'injected_queue_failure'; END; $fail$;
CREATE TRIGGER t4943_fail_queue_write BEFORE INSERT ON public.brand_reach_dirty_queue FOR EACH ROW EXECUTE FUNCTION pg_temp.t4943_fail_queue_write();
INSERT INTO public.brand_follows(user_id,brand_id) VALUES('49430000-0000-4000-8000-000000000004','49430000-1000-4000-8000-000000000003');
DROP TRIGGER t4943_fail_queue_write ON public.brand_reach_dirty_queue;
DO $t5_safety_net$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.brand_follows WHERE user_id='49430000-0000-4000-8000-000000000004' AND brand_id='49430000-1000-4000-8000-000000000003') THEN RAISE EXCEPTION 'T5 FAIL: source write did not survive'; END IF;
  IF NOT (SELECT circuit_open AND safe_reason_code='authority_unavailable' AND opened_at IS NOT NULL FROM public.brand_reach_control WHERE singleton) THEN RAISE EXCEPTION 'T5 FAIL: trigger failure did not open the circuit'; END IF;
END;
$t5_safety_net$;

-- T6: the queue and its drain stay private.
DO $t6_private$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.brand_reach_dirty_queue'::regclass) THEN RAISE EXCEPTION 'T6 FAIL: queue RLS off'; END IF;
  IF has_table_privilege('anon','public.brand_reach_dirty_queue','SELECT') OR has_table_privilege('authenticated','public.brand_reach_dirty_queue','SELECT')
    OR has_table_privilege('authenticated','public.brand_reach_dirty_queue','INSERT') THEN RAISE EXCEPTION 'T6 FAIL: queue grant leaked'; END IF;
  IF has_function_privilege('anon','public.issue_4943_drain_brand_reach_queue(integer)','EXECUTE')
    OR has_function_privilege('authenticated','public.issue_4943_drain_brand_reach_queue(integer)','EXECUTE')
    OR has_function_privilege('anon','public.issue_1777_refresh_brand_reach_batch(integer)','EXECUTE')
    OR has_function_privilege('authenticated','public.issue_1777_refresh_brand_reach_batch(integer)','EXECUTE') THEN RAISE EXCEPTION 'T6 FAIL: function grant leaked'; END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid='public.issue_1777_after_source_change()'::regprocedure) ~* '(mark_brand_reach_dirty|(insert into|update|delete from) public\.brand_reach_refresh_state)' THEN RAISE EXCEPTION 'T6 FAIL: trigger writes the shared state row again'; END IF;
END;
$t6_private$;

ROLLBACK;
SELECT 'issue_4943_brand_reach_queue_happy: PASS' AS result;
