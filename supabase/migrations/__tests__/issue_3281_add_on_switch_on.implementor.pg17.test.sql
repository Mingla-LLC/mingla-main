-- MINGLA-INVARIANT: I-ADDON-SWITCHED-ON | issue #3281 | After 20281228013281 every add_on_rollout switch reads true via issue_3281_add_on_switch and issue_3281_add_on_rollout_flags, with service_role-only access, and a later migration setting a switch false brings back that switch's refusal.
\set ON_ERROR_STOP on

-- #3281 switch-on (20281228013281). Runs after the full chain, the switch-on
-- last. Fails if the switch-on is reverted. The kill-switch proofs set
-- switches false only inside this transaction (rolled back).
--   T-1  all four switches on; updated_by names the migration
--   T-2  grants unchanged: anon and authenticated cannot read or flip them
--   T-3  the drift md5s pinned in the migration equal the replayed bodies
--   T-4  kill switch: multi_link off refuses a two-ticket save again; rsvp off
--        refuses an RSVP pick again
--   T-5  the migration's state guard refuses a second run
BEGIN;

CREATE FUNCTION pg_temp.raised(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

-- The migration's drift guard and state guard, copied (the file wraps itself
-- in BEGIN/COMMIT, so it cannot be \ir'd inside this transaction). The
-- migration runs them as two DO blocks; here they share one function, so the
-- loop record is named d: a record named r would shadow the table alias r in
-- the state check ("record r has no field id").
CREATE FUNCTION pg_temp.switch_on_guards() RETURNS text
LANGUAGE plpgsql AS $guard$
DECLARE d record; v_actual text;
BEGIN
  FOR d IN SELECT * FROM (VALUES
    ('public.issue_3281_add_on_switch(text)','53b5fa360555591aceabec7658a6eade'),
    ('public.issue_3281_add_on_rollout_flags()','f9b47846dd7df0aaec1a9481a246e67d'),
    ('public.issue_3281_assert_kept_extras_fit_tier(uuid,boolean,text[])','7b1dec6fb7e57990ab4f50d543fb6c52')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(d.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM d.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 switch-on drift: % expected %, got %',d.sig,d.expected_md5,v_actual;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.add_on_rollout) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM public.add_on_rollout r
        WHERE r.id AND NOT r.multi_link_enabled AND NOT r.free_parent_enabled
          AND NOT r.plan_enabled AND NOT r.rsvp_enabled) THEN
    RAISE EXCEPTION 'issue #3281 switch-on: expected one add_on_rollout row with every switch off';
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $guard$;

DO $test$
DECLARE
  v_role text;
  v_raised text;
BEGIN
  -- T-1
  IF NOT (public.issue_3281_add_on_switch('multi_link_enabled')
          AND public.issue_3281_add_on_switch('free_parent_enabled')
          AND public.issue_3281_add_on_switch('plan_enabled')
          AND public.issue_3281_add_on_switch('rsvp_enabled'))
     OR public.issue_3281_add_on_rollout_flags() IS DISTINCT FROM
        '{"addOnsEnabled":true,"addOnsOnPlanEnabled":true,"freeParentEnabled":true,"rsvpEnabled":true}'::jsonb THEN
    RAISE EXCEPTION 'T-1 every add-on switch must read on after the switch-on, got %',
      public.issue_3281_add_on_rollout_flags();
  END IF;
  IF (SELECT count(*) FROM public.add_on_rollout) <> 1
     OR (SELECT updated_by FROM public.add_on_rollout WHERE id) NOT LIKE 'migration 20281228013281%'
     OR obj_description('public.add_on_rollout'::regclass, 'pg_class') NOT LIKE '%all four on since 20281228013281%' THEN
    RAISE EXCEPTION 'T-1 the row must name the switch-on migration';
  END IF;

  -- T-2
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_table_privilege(v_role,'public.add_on_rollout','SELECT')
       OR has_table_privilege(v_role,'public.add_on_rollout','UPDATE')
       OR has_function_privilege(v_role,'public.issue_3281_add_on_switch(text)','EXECUTE')
       OR has_function_privilege(v_role,'public.issue_3281_add_on_rollout_flags()','EXECUTE') THEN
      RAISE EXCEPTION 'T-2 % must not reach the switches', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role','public.issue_3281_add_on_switch(text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.issue_3281_add_on_rollout_flags()','EXECUTE') THEN
    RAISE EXCEPTION 'T-2 service_role reads the switches';
  END IF;

  -- T-3 and T-5: the pinned md5s match (so the drift part passes), and the
  -- state part refuses because every switch is already on.
  v_raised := pg_temp.switch_on_guards();
  IF v_raised IS DISTINCT FROM 'issue #3281 switch-on: expected one add_on_rollout row with every switch off' THEN
    RAISE EXCEPTION 'T-3/T-5 expected only the state guard to refuse a second run, got %', v_raised;
  END IF;
  IF md5(pg_get_functiondef('public.issue_3281_assert_kept_extras_fit_tier(uuid,boolean,text[])'::regprocedure))
     <> '7b1dec6fb7e57990ab4f50d543fb6c52' THEN
    RAISE EXCEPTION 'T-3 the pinned S8 body md5 does not match the replay';
  END IF;
END;
$test$;

-- T-4: kill switches, inside this transaction only.
DO $test$
DECLARE
  v_owner uuid := '32819000-0000-4000-8b00-000000000001';
  v_brand uuid := '32819000-0000-4000-8b00-000000000002';
  v_event uuid := '32819000-0000-4000-8b00-000000000003';
  v_rsvp uuid := '32819000-0000-4000-8b00-000000000004';
  v_a uuid := '32819000-0000-4000-8b00-000000000011';
  v_b uuid := '32819000-0000-4000-8b00-000000000012';
  v_guest uuid := '32819000-0000-4000-8b00-000000000021';
  v_snack uuid;
  v_list jsonb;
  v_raised text;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'s9-owner@example.test'),(v_guest,'s9-guest@example.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'s9-owner@example.test');
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency)
  VALUES (v_brand,v_owner,'Switch-on brand','s9-brand','USD','stripe','US','US','USD');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,
    published_at,rsvp_allow_plus_ones,rsvp_plus_ones_max)
  VALUES
    (v_event,v_brand,v_owner,'Switch-on event','s9-event','event','scheduled','public','UTC','USD',now(),false,0),
    (v_rsvp,v_brand,v_owner,'Switch-on rsvp','s9-rsvp','rsvp','scheduled','public','UTC','USD',now(),false,0);
  INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master) VALUES
    (v_event,now()+interval '5 days',now()+interval '5 days 2 hours','UTC',true),
    (v_rsvp,now()+interval '6 days',now()+interval '6 days 3 hours','UTC',true);
  INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person)
  VALUES (v_a,v_event,'A',1000,'USD',false,100,false,1,10,true,false),
         (v_b,v_event,'B',1000,'USD',false,100,false,1,10,true,false);
  INSERT INTO public.ticket_add_ons(event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket,sort_order)
    VALUES (v_rsvp,'Snack box',0,5,false,1,0) RETURNING id INTO v_snack;
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id)
    VALUES (v_snack,v_rsvp,'rsvp',NULL);
  v_list := jsonb_build_array(jsonb_build_object('name','Shuttle','priceCents',500,'isUnlimited',true,
    'maxPerTicket',1,'targets',jsonb_build_array(
      jsonb_build_object('kind','ticket_type','ticketTypeId',v_a),
      jsonb_build_object('kind','ticket_type','ticketTypeId',v_b))));

  -- On: a two-ticket add-on saves.
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  v_raised := pg_temp.raised(format('SELECT public.biz_offering_add_ons_save(%L, %L::jsonb, 0)', v_event, v_list));
  IF v_raised IS NOT NULL THEN
    RAISE EXCEPTION 'T-4 with multi_link on a two-ticket add-on must save, got %', v_raised;
  END IF;

  -- multi_link off: the same save is refused again.
  UPDATE public.add_on_rollout SET multi_link_enabled = false, updated_at = now(), updated_by = 'pg17-test' WHERE id;
  v_raised := pg_temp.raised(format('SELECT public.biz_offering_add_ons_save(%L, %L::jsonb, %s)', v_event,
    jsonb_set(v_list, '{0,name}', '"Shuttle two"'),
    (public.biz_offering_add_ons(v_event)->>'revision')::bigint));
  IF v_raised IS DISTINCT FROM 'add_on_multi_link_off' THEN
    RAISE EXCEPTION 'T-4 multi_link off must refuse a two-ticket save, got %', v_raised;
  END IF;

  -- rsvp off: an RSVP pick is refused again.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.add_on_rollout SET rsvp_enabled = false, updated_at = now(), updated_by = 'pg17-test' WHERE id;
  v_raised := pg_temp.raised(format($s$SELECT public.issue_3281_submit_rsvp_with_add_ons(%L,%L,'Guest',
    's9-guest@example.test','+15553281931','going',0,'[]',NULL,'US',false,NULL,%L::jsonb)$s$,
    v_rsvp, v_guest, jsonb_build_array(jsonb_build_object('addOnId', v_snack, 'quantity', 1))::text));
  IF v_raised IS NULL OR v_raised NOT LIKE 'rsvp_add_ons_unavailable%' THEN
    RAISE EXCEPTION 'T-4 rsvp off must refuse an RSVP pick, got %', v_raised;
  END IF;
END;
$test$;

ROLLBACK;
