-- #3281 all-options (20290101033281): an add-on on every ticket, option or package, now and later.
-- MINGLA-INVARIANT: I-ADDON-ALL-OPTIONS | issue #3281 | An add-on saved with appliesToAll is linked to every live ticket of its offering and to every ticket added later (tg_3281_add_on_all_join); removing one of its ticket links by any writer turns the choice off and keeps the other links; RSVP offerings refuse it.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_owner uuid := '32813300-0000-4000-8300-000000000001';
  v_brand uuid := '32813300-0000-4000-8300-000000000003';
  v_event uuid := '32813300-0000-4000-8300-000000000004';
  v_trip uuid := '32813300-0000-4000-8300-000000000006';
  v_rsvp uuid := '32813300-0000-4000-8300-000000000007';
  v_gone uuid := '32813300-0000-4000-8300-000000000008';
  v_free uuid := '32813300-0000-4000-8300-000000000011';
  v_paid uuid := '32813300-0000-4000-8300-000000000012';
  v_vip uuid := '32813300-0000-4000-8300-000000000013';
  v_late uuid := '32813300-0000-4000-8300-000000000014';
  v_hidden uuid := '32813300-0000-4000-8300-000000000015';
  v_pkg_paid uuid := '32813300-0000-4000-8300-000000000016';
  v_pkg_free uuid := '32813300-0000-4000-8300-000000000017';
  v_pkg_paid2 uuid := '32813300-0000-4000-8300-000000000018';
  v_gone_ticket uuid := '32813300-0000-4000-8300-000000000019';
  v_payload jsonb;
  v_rev bigint;
  v_dinner uuid;
  v_tote uuid;
  v_transfer uuid;
  v_raised text;
  v_state text;
  v_many jsonb := '[]'::jsonb;
  i integer;
BEGIN
  INSERT INTO auth.users(id,email) VALUES(v_owner,'all-owner@example.test');
  INSERT INTO public.creator_accounts(id,email) VALUES(v_owner,'all-owner@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES(v_brand,v_owner,'All brand','all-brand','USD','stripe','US','US','USD');
  INSERT INTO public.events(
    id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency
  ) VALUES
    (v_event,v_brand,v_owner,'All event','all-event','event','scheduled','public','UTC','USD'),
    (v_trip,v_brand,v_owner,'All trip','all-trip','trip','draft','public','UTC','USD'),
    (v_rsvp,v_brand,v_owner,'All rsvp','all-rsvp','rsvp','scheduled','public','UTC','USD'),
    (v_gone,v_brand,v_owner,'All gone','all-gone','event','draft','public','UTC','USD');
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person
  ) VALUES
    (v_free,v_event,'Free entry',0,'USD',true,100,false,1,10,true,false),
    (v_paid,v_event,'Paid entry',1000,'USD',false,100,false,1,10,true,false),
    (v_vip,v_event,'VIP',5000,'USD',false,100,false,1,10,true,false),
    (v_pkg_paid,v_trip,'Shared room',250000,'USD',false,8,false,1,4,true,false),
    (v_gone_ticket,v_gone,'Gone entry',1000,'USD',false,10,false,1,4,true,false);

  -- Every switch ships on (20281228013281).
  IF NOT public.issue_3281_add_on_switch('multi_link_enabled')
     OR NOT public.issue_3281_add_on_switch('free_parent_enabled') THEN
    RAISE EXCEPTION 'expected the add-on switches on after the full chain';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);

  -- ---- T-1 All on: every live ticket, even with an empty list. --------------
  v_payload := public.biz_offering_add_ons_save(v_event, jsonb_build_array(
    jsonb_build_object('name','Dinner','priceCents',2500,'isUnlimited',false,'quantityTotal',40,
      'maxPerTicket',1,'appliesToAll',true,'targets','[]'::jsonb),
    jsonb_build_object('name','Tote','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'targets',jsonb_build_array(jsonb_build_object('kind','ticket_type','ticketTypeId',v_paid)))), 0);
  SELECT id INTO v_dinner FROM public.ticket_add_ons WHERE event_id = v_event AND name = 'Dinner';
  SELECT id INTO v_tote FROM public.ticket_add_ons WHERE event_id = v_event AND name = 'Tote';
  IF NOT (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_dinner)
     OR (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_tote)
     OR (SELECT count(*) FROM public.ticket_add_on_links WHERE add_on_id = v_dinner) <> 3
     OR (SELECT count(*) FROM public.ticket_add_on_links WHERE add_on_id = v_tote) <> 1
     OR (SELECT bool_and((a->>'appliesToAll')::boolean = (a->>'name' = 'Dinner'))
           FROM jsonb_array_elements(v_payload->'addOns') a) IS NOT TRUE
     OR jsonb_array_length(v_payload->'addOns'->0->'targets') <> 3 THEN
    RAISE EXCEPTION 'T-1 all-tickets save wrong: %', v_payload;
  END IF;
  IF (public.biz_offering_add_ons(v_event)->'addOns'->0->>'appliesToAll') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'T-1 the read must carry appliesToAll';
  END IF;
  v_rev := (v_payload->>'revision')::bigint;

  -- ---- T-2 A ticket added later joins it, and moves the revision. -----------
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person
  ) VALUES (v_late,v_event,'Late entry',2000,'USD',false,100,false,1,10,true,false);
  IF NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_dinner AND ticket_type_id = v_late)
     OR EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_tote AND ticket_type_id = v_late) THEN
    RAISE EXCEPTION 'T-2 a new ticket must join the all-tickets add-on only';
  END IF;
  -- T-11 the editor that read before the join is stale.
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_event, '[]'::jsonb, v_rev);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; v_state := SQLSTATE; END;
  IF v_raised IS DISTINCT FROM 'add_ons_changed_elsewhere' OR v_state <> 'PT409' THEN
    RAISE EXCEPTION 'T-11 a save from before the join must raise PT409, got % %', v_raised, v_state;
  END IF;

  -- ---- T-3 A removed ticket does not join; it joins when it comes back. -----
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person,deleted_at
  ) VALUES (v_hidden,v_event,'Removed',2000,'USD',false,100,false,1,10,true,false,now());
  IF EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE ticket_type_id = v_hidden) THEN
    RAISE EXCEPTION 'T-3 a removed ticket must not join';
  END IF;
  UPDATE public.ticket_types SET deleted_at = NULL WHERE id = v_hidden;
  IF NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_dinner AND ticket_type_id = v_hidden) THEN
    RAISE EXCEPTION 'T-3 a ticket that comes back must join';
  END IF;
  -- Removing it again (soft delete) leaves "all" on.
  UPDATE public.ticket_types SET deleted_at = now() WHERE id = v_hidden;
  DELETE FROM public.ticket_add_on_links WHERE ticket_type_id = v_hidden;
  IF NOT (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_dinner) THEN
    RAISE EXCEPTION 'T-3 dropping a removed ticket''s link must keep "all" on';
  END IF;

  -- ---- T-5 Any writer taking one live ticket off turns "all" off. -----------
  DELETE FROM public.ticket_add_on_links WHERE add_on_id = v_dinner AND ticket_type_id = v_free;
  IF (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_dinner)
     OR (SELECT count(*) FROM public.ticket_add_on_links WHERE add_on_id = v_dinner) <> 3 THEN
    RAISE EXCEPTION 'T-5 one ticket off must turn "all" off and keep the other links';
  END IF;

  -- ---- T-4 Saving "all" off keeps exactly the listed links. -----------------
  v_payload := public.biz_offering_add_ons(v_event);
  v_payload := public.biz_offering_add_ons_save(v_event, jsonb_build_array(
    jsonb_build_object('id',v_dinner,'name','Dinner','priceCents',2500,'isUnlimited',false,'quantityTotal',40,
      'maxPerTicket',1,'appliesToAll',true,'targets','[]'::jsonb),
    jsonb_build_object('id',v_tote,'name','Tote','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'targets',jsonb_build_array(jsonb_build_object('kind','ticket_type','ticketTypeId',v_paid)))),
    (v_payload->>'revision')::bigint);
  IF (SELECT count(*) FROM public.ticket_add_on_links WHERE add_on_id = v_dinner) <> 4 THEN
    RAISE EXCEPTION 'T-4 turning "all" back on must link every live ticket';
  END IF;
  v_payload := public.biz_offering_add_ons_save(v_event, jsonb_build_array(
    jsonb_build_object('id',v_dinner,'name','Dinner','priceCents',2500,'isUnlimited',false,'quantityTotal',40,
      'maxPerTicket',1,'appliesToAll',false,'targets',jsonb_build_array(
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_paid),
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_vip))),
    jsonb_build_object('id',v_tote,'name','Tote','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'targets',jsonb_build_array(jsonb_build_object('kind','ticket_type','ticketTypeId',v_paid)))),
    (v_payload->>'revision')::bigint);
  IF (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_dinner)
     OR (SELECT count(*) FROM public.ticket_add_on_links WHERE add_on_id = v_dinner) <> 2 THEN
    RAISE EXCEPTION 'T-4 "all" off must keep only the listed links: %', v_payload;
  END IF;
  -- With "all" off a new ticket joins nothing.
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person
  ) VALUES ('32813300-0000-4000-8300-000000000020',v_event,'Later still',2000,'USD',false,100,false,1,10,true,false);
  IF EXISTS (SELECT 1 FROM public.ticket_add_on_links
              WHERE ticket_type_id = '32813300-0000-4000-8300-000000000020') THEN
    RAISE EXCEPTION 'T-4 with "all" off a new ticket must join nothing';
  END IF;

  -- ---- T-6 An RSVP has no tickets: "all" is refused. ------------------------
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_rsvp, jsonb_build_array(
    jsonb_build_object('name','Coat check','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'appliesToAll',true,'targets',jsonb_build_array(jsonb_build_object('kind','rsvp')))), 0);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; END;
  IF v_raised IS DISTINCT FROM 'add_on_link_wrong_offering' THEN
    RAISE EXCEPTION 'T-6 RSVP all must be refused, got %', v_raised;
  END IF;

  -- ---- T-7 appliesToAll must be a JSON boolean. -----------------------------
  v_payload := public.biz_offering_add_ons(v_event);
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_event, jsonb_build_array(
    jsonb_build_object('name','Bad','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'appliesToAll','yes','targets','[]'::jsonb)), (v_payload->>'revision')::bigint);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; END;
  IF v_raised IS DISTINCT FROM 'add_ons_invalid' THEN
    RAISE EXCEPTION 'T-7 a non-boolean appliesToAll must be refused, got %', v_raised;
  END IF;
  -- An empty list without "all" still needs a ticket.
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_event, jsonb_build_array(
    jsonb_build_object('name','Bad','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'targets','[]'::jsonb)), (v_payload->>'revision')::bigint);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; END;
  IF v_raised IS DISTINCT FROM 'add_on_target_required' THEN
    RAISE EXCEPTION 'T-7 an empty list without all must be refused, got %', v_raised;
  END IF;

  -- ---- T-8 Free parents off: a paid "all" add-on skips free packages. -------
  v_payload := public.biz_offering_add_ons_save(v_trip, jsonb_build_array(
    jsonb_build_object('name','Transfer','priceCents',4000,'isUnlimited',true,'maxPerTicket',1,
      'appliesToAll',true,'targets','[]'::jsonb)), 0);
  SELECT id INTO v_transfer FROM public.ticket_add_ons WHERE event_id = v_trip;
  UPDATE public.add_on_rollout SET free_parent_enabled = false WHERE id;
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person
  ) VALUES
    (v_pkg_free,v_trip,'Free seat',0,'USD',true,8,false,1,4,true,false),
    (v_pkg_paid2,v_trip,'Private room',350000,'USD',false,8,false,1,4,true,false);
  IF EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE ticket_type_id = v_pkg_free)
     OR NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links
                     WHERE add_on_id = v_transfer AND ticket_type_id = v_pkg_paid2)
     OR NOT (SELECT applies_to_all FROM public.ticket_add_ons WHERE id = v_transfer) THEN
    RAISE EXCEPTION 'T-8 with free parents off a paid all add-on must skip the free package only';
  END IF;
  -- And the save refuses "all" for it while a free package exists.
  v_payload := public.biz_offering_add_ons(v_trip);
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_trip, jsonb_build_array(
    jsonb_build_object('id',v_transfer,'name','Transfer','priceCents',4000,'isUnlimited',true,'maxPerTicket',1,
      'appliesToAll',true,'targets','[]'::jsonb)), (v_payload->>'revision')::bigint);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; END;
  IF v_raised IS DISTINCT FROM 'paid_extra_on_free_ticket' THEN
    RAISE EXCEPTION 'T-8 paid all with a free package and free parents off must be refused, got %', v_raised;
  END IF;
  UPDATE public.add_on_rollout SET free_parent_enabled = true WHERE id;

  -- ---- T-9 A removed (unlisted) add-on joins nothing. -----------------------
  v_payload := public.biz_offering_add_ons(v_trip);
  PERFORM public.biz_offering_add_ons_save(v_trip, '[]'::jsonb, (v_payload->>'revision')::bigint);
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person
  ) VALUES ('32813300-0000-4000-8300-000000000021',v_trip,'Suite',450000,'USD',false,4,false,1,4,true,false);
  IF EXISTS (SELECT 1 FROM public.ticket_add_on_links
              WHERE ticket_type_id = '32813300-0000-4000-8300-000000000021') THEN
    RAISE EXCEPTION 'T-9 a stopped add-on must not join a new package';
  END IF;

  -- ---- T-10 At most 20 all-tickets add-ons per offering. --------------------
  FOR i IN 1..21 LOOP
    v_many := v_many || jsonb_build_array(jsonb_build_object('name','Extra '||i,'priceCents',0,
      'isUnlimited',true,'maxPerTicket',1,'appliesToAll',true,'targets','[]'::jsonb));
  END LOOP;
  v_payload := public.biz_offering_add_ons(v_trip);
  v_raised := NULL;
  BEGIN PERFORM public.biz_offering_add_ons_save(v_trip, v_many, (v_payload->>'revision')::bigint);
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM; END;
  IF v_raised IS DISTINCT FROM 'add_ons_too_many_for_ticket' THEN
    RAISE EXCEPTION 'T-10 21 all-tickets add-ons must be refused, got %', v_raised;
  END IF;

  -- ---- T-12 Deleting a ticket or a whole offering outright still works. -----
  PERFORM public.biz_offering_add_ons_save(v_gone, jsonb_build_array(
    jsonb_build_object('name','Parking','priceCents',0,'isUnlimited',true,'maxPerTicket',1,
      'appliesToAll',true,'targets','[]'::jsonb)), 0);
  DELETE FROM public.ticket_types WHERE id = v_gone_ticket;
  IF NOT (SELECT applies_to_all FROM public.ticket_add_ons WHERE event_id = v_gone) THEN
    RAISE EXCEPTION 'T-12 a ticket deleted outright must leave "all" on';
  END IF;
  DELETE FROM public.events WHERE id = v_gone;
  IF EXISTS (SELECT 1 FROM public.ticket_add_ons WHERE event_id = v_gone) THEN
    RAISE EXCEPTION 'T-12 the offering''s add-ons must go with it';
  END IF;

  -- ---- T-13 Grants: the trigger functions are not callable by clients. ------
  IF has_function_privilege('authenticated', 'public.tg_3281_add_on_all_join()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.tg_3281_add_on_all_left()', 'EXECUTE') THEN
    RAISE EXCEPTION 'T-13 trigger functions must not be executable by clients';
  END IF;
END;
$test$;

ROLLBACK;
