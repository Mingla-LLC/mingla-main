-- MINGLA-INVARIANT: I-ADDON-LINKS-ONLY | issue #3281 | ticket_add_ons has no ticket_type_id; every writer links explicitly and every reader, price check and door line reads ticket_add_on_links.
\set ON_ERROR_STOP on

-- #3281 S8 (20281228003281): the add-on's own ticket column, its bridge, FK and
-- index are gone; the three writers link explicitly; and the old per-ticket
-- checks learn about shared and free-parent add-ons before the switch-on.
--
-- Cases and the fix each one pins (fails on revert of that hunk):
--   T-COL          the drops and the "nobody names the column" post-assert
--   T-PUBLISH      publish (hunk 1) owns and links its add-on; the quote prices it
--   T-SYNC-NEW     2a: a tier-JSON live edit links its new add-on itself
--   T-SYNC-FREE    2b: a paid extra on a free tier follows free_parent_enabled
--   T-KEPT-FREE    B-1: a live edit of a free tier keeps a paid add-on once free parents are on
--   T-SYNC-UNLINK  2d: dropping a shared add-on from one tier removes only that link
--   T-SYNC-DATES   2c: a shared add-on is judged on the union of its tickets' dates
--   T-KEPT-DATES   B-2: the same for a live edit without extras
--   T-RSVP-PAID    B-3: a paid add-on on an RSVP is refused even with free parents on
--   T-SAVE         the editor save keeps links equal to its targets, with no column
--   T-READERS      readers, the public attach step and the session stock read links
--   T-DOOR         the door lists an order's add-on line
--   T-STRIP        a removed date comes off an add-on found by its offering
BEGIN;

CREATE FUNCTION pg_temp.raised(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 S8 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.switches(p_multi boolean, p_free boolean, p_plan boolean, p_rsvp boolean) RETURNS void
LANGUAGE sql AS $$
  UPDATE public.add_on_rollout SET multi_link_enabled = p_multi, free_parent_enabled = p_free,
    plan_enabled = p_plan, rsvp_enabled = p_rsvp, updated_at = now(), updated_by = 'pg17-test'
  WHERE id;
$$;

-- Every live tier of an offering, as the Host sends them without extras.
CREATE FUNCTION pg_temp.tiers(p_event uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object(
      'id', tt.id, 'name', tt.name, 'isFree', tt.is_free,
      'priceGbp', CASE WHEN tt.is_free THEN NULL ELSE tt.price_cents / 100.0 END,
      'isUnlimited', tt.is_unlimited, 'capacity', tt.quantity_total, 'visibility', 'public',
      'displayOrder', tt.display_order, 'availableAt', 'online',
      'minPurchaseQty', tt.min_purchase_qty, 'maxPurchaseQty', tt.max_purchase_qty)
    ORDER BY tt.display_order, tt.created_at, tt.id)
    FROM public.ticket_types tt WHERE tt.event_id = p_event AND tt.deleted_at IS NULL;
$$;

-- No public function names an add-on's own ticket (comments stripped): the
-- same patterns as the migration's post-assert.
CREATE FUNCTION pg_temp.column_namers() RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(f.proname, ', ' ORDER BY f.proname)
    FROM (SELECT p.proname, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS s
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')) f
   WHERE f.s ~ '\mticket_add_ons\s*\([^)]*\mticket_type_id'
      OR f.s ~ '\mticket_add_ons(\s+a)?\s+SET\s[^;]*[\s,]ticket_type_id\s*='
      OR f.s ~ '\mticket_add_ons\.ticket_type_id'
      OR f.s ~ '\m(v_existing|v_add_on)\.ticket_type_id'
      OR (f.s ~ '\mticket_add_ons\s+a\M' AND f.s ~ '\ma\.ticket_type_id');
$$;

DO $test$
DECLARE
  v_owner uuid := '32818000-0000-4000-8b00-000000000001';
  v_brand uuid := '32818000-0000-4000-8b00-000000000002';
  v_event uuid := '32818000-0000-4000-8b00-000000000003';
  v_event2 uuid := '32818000-0000-4000-8b00-000000000004';
  v_rsvp uuid := '32818000-0000-4000-8b00-000000000005';
  v_fri uuid := '32818000-0000-4000-8b00-000000000011';
  v_sat uuid := '32818000-0000-4000-8b00-000000000012';
  v_sun uuid := '32818000-0000-4000-8b00-000000000013';
  v_e2_fri uuid := '32818000-0000-4000-8b00-000000000014';
  v_e2_sat uuid := '32818000-0000-4000-8b00-000000000015';
  v_p uuid := '32818000-0000-4000-8b00-000000000021';
  v_q uuid := '32818000-0000-4000-8b00-000000000022';
  v_a uuid := '32818000-0000-4000-8b00-000000000023';
  v_b uuid := '32818000-0000-4000-8b00-000000000024';
  v_f uuid := '32818000-0000-4000-8b00-000000000025';
  v_c uuid := '32818000-0000-4000-8b00-000000000026';
  v_d uuid := '32818000-0000-4000-8b00-000000000027';
  v_paid_on_free uuid := '32818000-0000-4000-8b00-000000000031';
  v_shared uuid := '32818000-0000-4000-8b00-000000000032';
  v_solo uuid := '32818000-0000-4000-8b00-000000000033';
  v_sat_only uuid := '32818000-0000-4000-8b00-000000000034';
  v_narrow uuid := '32818000-0000-4000-8b00-000000000035';
  v_strip uuid := '32818000-0000-4000-8b00-000000000036';
  v_order uuid := '32818000-0000-4000-8b00-000000000041';
  v_attempt uuid := '32818000-0000-4000-8b00-000000000042';
  v_add_on uuid;
  v_w uuid;
  v_rev bigint;
  v_quote jsonb;
  v_out jsonb;
  v_lines jsonb;
  v_created jsonb;
  v_session uuid;
  v_raised text;
BEGIN
  -- ── T-COL ───────────────────────────────────────────────────────────────
  PERFORM pg_temp.ok(NOT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = 'public.ticket_add_ons'::regclass
         AND attname = 'ticket_type_id' AND NOT attisdropped),
    'T-COL ticket_add_ons.ticket_type_id is gone');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_add_ons_ticket_type_id_fkey')
    AND to_regclass('public.idx_ticket_add_ons_ticket_type') IS NULL,
    'T-COL its FK and index are gone');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname LIKE 'tg\_3281\_add\_on\_legacy%')
    AND to_regprocedure('public.tg_3281_add_on_legacy_ticket_bridge()') IS NULL
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'tg_3281_bump_add_on_revision'),
    'T-COL the bridge triggers and function are gone; the revision trigger stays');
  PERFORM pg_temp.ok(pg_temp.column_namers() IS NULL,
    'T-COL no public function names an add-on''s own ticket: ' || COALESCE(pg_temp.column_namers(), 'none'));
  PERFORM pg_temp.ok(
    NOT has_function_privilege('authenticated', 'public.issue_3281_sync_live_tier_extras(uuid,uuid,jsonb,boolean,text[])', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_publish_tier_extras(uuid,jsonb,text,jsonb,text[])', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_assert_kept_extras_fit_tier(uuid,boolean,text[])', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.biz_offering_add_ons_save(uuid,jsonb,bigint)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_offering_add_ons_save(uuid,jsonb,bigint)', 'EXECUTE'),
    'T-COL re-emitted grants unchanged');

  -- ── Fixture ─────────────────────────────────────────────────────────────
  PERFORM pg_temp.switches(false, false, false, false);
  INSERT INTO auth.users(id,email) VALUES (v_owner,'s8-owner@example.test');
  INSERT INTO public.creator_accounts(id,email) VALUES (v_owner,'s8-owner@example.test');
  INSERT INTO public.brands(
    id,account_id,name,slug,default_currency,payment_provider,payment_country,
    pricing_region,pricing_currency
  ) VALUES (v_brand,v_owner,'S8 brand','s8-brand','USD','stripe','US','US','USD');
  INSERT INTO public.stripe_connect_accounts(
    brand_id,stripe_account_id,charges_enabled,payouts_enabled,country,default_currency
  ) VALUES (v_brand,'acct_s8',true,true,'US','usd');
  INSERT INTO public.events(
    id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,
    is_multi_date,multi_date_pricing_mode
  ) VALUES
    (v_event,v_brand,v_owner,'S8 weekend','s8-weekend','event','scheduled','public','UTC','USD',true,'per_day'),
    (v_event2,v_brand,v_owner,'S8 shared','s8-shared','event','scheduled','public','UTC','USD',true,'per_day');
  INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency)
    VALUES (v_rsvp,v_brand,v_owner,'S8 rsvp','s8-rsvp','rsvp','scheduled','public','UTC','USD');
  INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master,occurrence_key) VALUES
    (v_fri,v_event,date_trunc('minute',now())+interval '1 day',now()+interval '1 day 2 hours','UTC',true,'fri'),
    (v_sat,v_event,date_trunc('minute',now())+interval '2 days',now()+interval '2 days 2 hours','UTC',false,'sat'),
    (v_sun,v_event,date_trunc('minute',now())+interval '3 days',now()+interval '3 days 2 hours','UTC',false,'sun'),
    (v_e2_fri,v_event2,date_trunc('minute',now())+interval '1 day',now()+interval '1 day 2 hours','UTC',true,'fri'),
    (v_e2_sat,v_event2,date_trunc('minute',now())+interval '2 days',now()+interval '2 days 2 hours','UTC',false,'sat');
  INSERT INTO public.ticket_types(
    id,event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
    min_purchase_qty,max_purchase_qty,available_online,available_in_person,valid_occurrence_keys,display_order
  ) VALUES
    (v_p,v_event,'Weekend P',1000,'USD',false,100,false,1,10,true,false,NULL,0),
    (v_q,v_event,'Weekend Q',1000,'USD',false,100,false,1,10,true,false,NULL,1),
    (v_a,v_event,'Friday A',1000,'USD',false,100,false,1,10,true,false,ARRAY['fri'],2),
    (v_b,v_event,'Saturday B',1000,'USD',false,100,false,1,10,true,false,ARRAY['sat'],3),
    (v_f,v_event,'Free F',0,NULL,true,100,false,1,10,true,false,NULL,4),
    (v_c,v_event2,'Shared C',1000,'USD',false,100,false,1,10,true,false,NULL,0),
    (v_d,v_event2,'Shared D',1000,'USD',false,100,false,1,10,true,false,NULL,1);

  -- ── T-PUBLISH (hunk 1) ──────────────────────────────────────────────────
  PERFORM public.issue_3281_publish_tier_extras(v_p,
    '{"isFree":false,"extras":[{"id":"pub","name":"Programme","priceGbp":2,"isUnlimited":true,"maxPerTicket":1}]}',
    'single', '[]'::jsonb, NULL);
  SELECT a.id INTO v_add_on FROM public.ticket_add_ons a WHERE a.event_id = v_event AND a.name = 'Programme';
  PERFORM pg_temp.ok(v_add_on IS NOT NULL
    AND (SELECT count(*) FROM public.ticket_add_on_links l WHERE l.add_on_id = v_add_on) = 1
    AND EXISTS (SELECT 1 FROM public.ticket_add_on_links l WHERE l.add_on_id = v_add_on
                   AND l.ticket_type_id = v_p AND l.target_kind = 'ticket_type' AND l.event_id = v_event),
    'T-PUBLISH a published extra is owned by its offering with exactly one link to its ticket');
  v_quote := public.issue_3872_ticket_quote(v_event,
    jsonb_build_array(jsonb_build_object('ticketTypeId',v_p,'quantity',1,
      'addOns',jsonb_build_array(jsonb_build_object('addOnId',v_add_on,'quantity',1)))),
    ARRAY[v_fri,v_sat],NULL,NULL,NULL,'full',NULL,'buyer@example.test','+15555550931',NULL,NULL,false);
  PERFORM pg_temp.ok((v_quote->>'extrasTotalCents')::integer = 200
    AND v_quote->'extras'->0->>'ticketTypeId' = v_p::text,
    'T-PUBLISH the buyer quote prices it with its ticket: ' || COALESCE(v_quote->>'extrasTotalCents', 'null'));

  -- ── T-SYNC-NEW (2a) ─────────────────────────────────────────────────────
  PERFORM public.issue_3281_sync_live_tier_extras(v_q, v_event,
    '[{"id":"draft-poster","name":"Poster","priceGbp":3,"isUnlimited":true,"maxPerTicket":1}]'::jsonb, false, NULL);
  SELECT a.id INTO v_add_on FROM public.ticket_add_ons a WHERE a.event_id = v_event AND a.name = 'Poster';
  PERFORM pg_temp.ok(v_add_on IS NOT NULL
    AND (SELECT count(*) FROM public.ticket_add_on_links l WHERE l.add_on_id = v_add_on) = 1
    AND EXISTS (SELECT 1 FROM public.ticket_add_on_links l WHERE l.add_on_id = v_add_on AND l.ticket_type_id = v_q),
    'T-SYNC-NEW a new tier-JSON extra gets exactly one link to its tier');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(public.issue_3281_public_ticket_extras(v_q)) x
                              WHERE x->>'id' = v_add_on::text),
    'T-SYNC-NEW the public reader lists it under its tier');
  PERFORM pg_temp.ok((public.issue_3281_price_extras(v_event,
      jsonb_build_array(jsonb_build_object('ticketTypeId',v_q,'quantity',1,
        'addOns',jsonb_build_array(jsonb_build_object('addOnId',v_add_on,'quantity',1)))),
      ARRAY[v_fri,v_sat], false)->>'totalCents')::integer = 300,
    'T-SYNC-NEW the price check prices it with its tier');

  -- ── T-SYNC-FREE (2b) ────────────────────────────────────────────────────
  v_raised := pg_temp.raised(format($s$SELECT public.issue_3281_sync_live_tier_extras(%L, %L,
    '[{"id":"draft-drink","name":"Drink","priceGbp":4,"isUnlimited":true,"maxPerTicket":1}]'::jsonb, true, NULL)$s$,
    v_f, v_event));
  PERFORM pg_temp.ok(v_raised = 'paid_extra_on_free_ticket',
    'T-SYNC-FREE free parents off: a paid extra on a free tier is refused: ' || COALESCE(v_raised, 'saved'));
  PERFORM pg_temp.switches(false, true, false, false);
  v_raised := pg_temp.raised(format($s$SELECT public.issue_3281_sync_live_tier_extras(%L, %L,
    '[{"id":"draft-drink","name":"Drink","priceGbp":4,"isUnlimited":true,"maxPerTicket":1}]'::jsonb, true, NULL)$s$,
    v_f, v_event));
  PERFORM pg_temp.ok(v_raised IS NULL AND EXISTS (
      SELECT 1 FROM public.ticket_add_ons a JOIN public.ticket_add_on_links l ON l.add_on_id = a.id
       WHERE a.name = 'Drink' AND a.is_active AND l.ticket_type_id = v_f),
    'T-SYNC-FREE free parents on: the paid extra saves on the free tier: ' || COALESCE(v_raised, 'saved'));
  -- Back to an empty free tier for the next case.
  PERFORM public.issue_3281_sync_live_tier_extras(v_f, v_event, '[]'::jsonb, true, NULL);

  -- ── T-KEPT-FREE (B-1) ───────────────────────────────────────────────────
  INSERT INTO public.ticket_add_ons(id,event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket)
    VALUES (v_paid_on_free,v_event,'Paid drink',800,NULL,true,1);
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id)
    VALUES (v_paid_on_free,v_event,'ticket_type',v_f);
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  v_raised := pg_temp.raised(format($s$SELECT public.business_patch_event_ticket_tiers(%L, %L::jsonb,
    NULL, NULL, gen_random_uuid(), 'Rename nothing, keep every add-on')$s$, v_event, pg_temp.tiers(v_event)));
  PERFORM pg_temp.ok(v_raised IS NULL,
    'T-KEPT-FREE free parents on: a live edit of a free ticket with a paid add-on saves: ' || COALESCE(v_raised, 'saved'));
  PERFORM pg_temp.switches(false, false, false, false);
  v_raised := pg_temp.raised(format($s$SELECT public.business_patch_event_ticket_tiers(%L, %L::jsonb,
    NULL, NULL, gen_random_uuid(), 'Rename nothing, keep every add-on')$s$, v_event, pg_temp.tiers(v_event)));
  PERFORM pg_temp.ok(v_raised = 'paid_extra_on_free_ticket',
    'T-KEPT-FREE free parents off: the same edit is refused: ' || COALESCE(v_raised, 'saved'));
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.ticket_add_ons SET is_active = false, updated_at = now() WHERE id = v_paid_on_free;

  -- ── T-SYNC-UNLINK (2d) ──────────────────────────────────────────────────
  PERFORM pg_temp.switches(true, true, false, false);
  INSERT INTO public.ticket_add_ons(id,event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket)
    VALUES (v_shared,v_event,'Shared shuttle',500,NULL,true,1),
           (v_solo,v_event,'Solo scarf',600,NULL,true,1);
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id) VALUES
    (v_shared,v_event,'ticket_type',v_a),(v_shared,v_event,'ticket_type',v_b),
    (v_solo,v_event,'ticket_type',v_a);
  PERFORM public.issue_3281_sync_live_tier_extras(v_a, v_event, '[]'::jsonb, false, ARRAY['fri']);
  PERFORM pg_temp.ok((SELECT is_active FROM public.ticket_add_ons WHERE id = v_shared)
    AND NOT EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_shared AND ticket_type_id = v_a)
    AND EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_shared AND ticket_type_id = v_b),
    'T-SYNC-UNLINK a shared add-on left off one tier loses only that link and stays on sale');
  PERFORM pg_temp.ok((public.issue_3281_price_extras(v_event,
      jsonb_build_array(jsonb_build_object('ticketTypeId',v_b,'quantity',1,
        'addOns',jsonb_build_array(jsonb_build_object('addOnId',v_shared,'quantity',1)))),
      ARRAY[v_sat], false)->>'totalCents')::integer = 500,
    'T-SYNC-UNLINK it is still buyable with the other tier');
  PERFORM pg_temp.ok(NOT (SELECT is_active FROM public.ticket_add_ons WHERE id = v_solo)
    AND EXISTS (SELECT 1 FROM public.ticket_add_on_links WHERE add_on_id = v_solo AND ticket_type_id = v_a),
    'T-SYNC-UNLINK an add-on that came with that tier alone stops selling and keeps its link');

  -- ── T-SYNC-DATES (2c) ───────────────────────────────────────────────────
  INSERT INTO public.ticket_add_ons(id,event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket,
    valid_occurrence_keys)
    VALUES (v_sat_only,v_event,'Saturday brunch',700,NULL,true,1,ARRAY['sat']);
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id) VALUES
    (v_sat_only,v_event,'ticket_type',v_a),(v_sat_only,v_event,'ticket_type',v_b);
  v_raised := pg_temp.raised(format($s$SELECT public.issue_3281_sync_live_tier_extras(%L, %L,
    jsonb_build_array(jsonb_build_object('id',%L,'name','Saturday brunch','priceGbp',7,'isUnlimited',true,
      'maxPerTicket',1,'validDayIds',jsonb_build_array('sat'))), false, ARRAY['fri'])$s$, v_a, v_event, v_sat_only));
  PERFORM pg_temp.ok(v_raised IS NULL AND (SELECT is_active FROM public.ticket_add_ons WHERE id = v_sat_only),
    'T-SYNC-DATES a Friday tier sends back an add-on it shares with a Saturday tier, dated Saturday: '
      || COALESCE(v_raised, 'saved'));
  v_raised := pg_temp.raised(format($s$SELECT public.issue_3281_sync_live_tier_extras(%L, %L,
    jsonb_build_array(jsonb_build_object('id',%L,'name','Saturday brunch','priceGbp',7,'isUnlimited',true,
      'maxPerTicket',1,'validDayIds',jsonb_build_array('sat')),
      jsonb_build_object('id','draft-new-sat','name','New Saturday thing','priceGbp',1,'isUnlimited',true,
      'maxPerTicket',1,'validDayIds',jsonb_build_array('sat'))), false, ARRAY['fri'])$s$, v_a, v_event, v_sat_only));
  PERFORM pg_temp.ok(v_raised = 'extra_day_scope_outside_ticket',
    'T-SYNC-DATES a new extra still has to fit its own tier''s dates: ' || COALESCE(v_raised, 'saved'));

  -- ── T-KEPT-DATES (B-2) ──────────────────────────────────────────────────
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  v_raised := pg_temp.raised(format($s$SELECT public.business_patch_event_ticket_tiers(%L, %L::jsonb,
    NULL, NULL, gen_random_uuid(), 'Rename nothing, keep every add-on')$s$, v_event, pg_temp.tiers(v_event)));
  PERFORM pg_temp.ok(v_raised IS NULL,
    'T-KEPT-DATES a live edit keeps an add-on dated on another linked ticket''s date: ' || COALESCE(v_raised, 'saved'));
  INSERT INTO public.ticket_add_ons(id,event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket,
    valid_occurrence_keys)
    VALUES (v_narrow,v_event,'Misdated',100,NULL,true,1,ARRAY['sat']);
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id)
    VALUES (v_narrow,v_event,'ticket_type',v_a);
  v_raised := pg_temp.raised(format($s$SELECT public.business_patch_event_ticket_tiers(%L, %L::jsonb,
    NULL, NULL, gen_random_uuid(), 'Rename nothing, keep every add-on')$s$, v_event, pg_temp.tiers(v_event)));
  PERFORM pg_temp.ok(v_raised = 'extra_day_scope_outside_ticket',
    'T-KEPT-DATES a single-link add-on outside its tier''s dates is still refused: ' || COALESCE(v_raised, 'saved'));
  UPDATE public.ticket_add_ons SET is_active = false, updated_at = now() WHERE id = v_narrow;

  -- ── T-RSVP-PAID (B-3) ───────────────────────────────────────────────────
  PERFORM pg_temp.switches(true, true, true, true);
  v_raised := pg_temp.raised(format($s$SELECT public.biz_offering_add_ons_save(%L,
    '[{"name":"Dinner seat","priceCents":3000,"isUnlimited":true,"maxPerTicket":1,"targets":[{"kind":"rsvp"}]}]'::jsonb,
    0)$s$, v_rsvp));
  PERFORM pg_temp.ok(v_raised = 'paid_extra_on_free_ticket',
    'T-RSVP-PAID a paid add-on on an RSVP is refused with every switch on: ' || COALESCE(v_raised, 'saved'));
  v_out := public.biz_offering_add_ons_save(v_rsvp,
    '[{"name":"Welcome drink","priceCents":0,"isUnlimited":true,"maxPerTicket":1,"targets":[{"kind":"rsvp"}]}]'::jsonb, 0);
  PERFORM pg_temp.ok(jsonb_array_length(v_out->'addOns') = 1
    AND v_out->'addOns'->0->'targets' = '[{"kind":"rsvp"}]'::jsonb,
    'T-RSVP-PAID a free RSVP add-on still saves');

  -- ── T-SAVE ──────────────────────────────────────────────────────────────
  v_out := public.biz_offering_add_ons_save(v_event2, jsonb_build_array(jsonb_build_object(
      'name','Shared tote','priceCents',500,'isUnlimited',false,'quantityTotal',2,'maxPerTicket',1,
      'targets',jsonb_build_array(
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_c),
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_d)))),
    (public.biz_offering_add_ons(v_event2)->>'revision')::bigint);
  SELECT a.id INTO v_w FROM public.ticket_add_ons a WHERE a.event_id = v_event2 AND a.name = 'Shared tote';
  PERFORM pg_temp.ok(ARRAY(SELECT l.ticket_type_id FROM public.ticket_add_on_links l
                            WHERE l.add_on_id = v_w ORDER BY l.ticket_type_id) = ARRAY[v_c, v_d],
    'T-SAVE targets [C,D] give exactly the links C and D');
  v_rev := (v_out->>'revision')::bigint;
  v_out := public.biz_offering_add_ons_save(v_event2, jsonb_build_array(jsonb_build_object(
      'id',v_w,'name','Shared tote','priceCents',500,'isUnlimited',false,'quantityTotal',2,'maxPerTicket',1,
      'targets',jsonb_build_array(jsonb_build_object('kind','ticket_type','ticketTypeId',v_d)))), v_rev);
  PERFORM pg_temp.ok(ARRAY(SELECT l.ticket_type_id FROM public.ticket_add_on_links l WHERE l.add_on_id = v_w)
                     = ARRAY[v_d],
    'T-SAVE targets [D] leave exactly the link D');
  PERFORM pg_temp.ok(pg_get_functiondef('public.biz_offering_add_ons_save(uuid,jsonb,bigint)'::regprocedure)
      !~ '\mticket_add_ons\s*\([^)]*\mticket_type_id'
    AND position('v_first_ticket' IN pg_get_functiondef('public.biz_offering_add_ons_save(uuid,jsonb,bigint)'::regprocedure)) = 0,
    'T-SAVE the save names no add-on ticket column');
  v_out := public.biz_offering_add_ons_save(v_event2, jsonb_build_array(jsonb_build_object(
      'id',v_w,'name','Shared tote','priceCents',500,'isUnlimited',false,'quantityTotal',2,'maxPerTicket',1,
      'targets',jsonb_build_array(
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_c),
        jsonb_build_object('kind','ticket_type','ticketTypeId',v_d)))), (v_out->>'revision')::bigint);

  -- ── T-READERS ───────────────────────────────────────────────────────────
  v_out := public.business_event_ticket_extras(v_event2);
  PERFORM pg_temp.ok(v_out ? v_c::text AND v_out ? v_d::text
    AND v_out->v_c::text->0->>'id' = v_w::text AND v_out->v_d::text->0->>'id' = v_w::text,
    'T-READERS the Host reader keys the shared add-on under both tickets');
  v_out := public.issue_3281_offering_add_ons_json(v_event2);
  PERFORM pg_temp.ok(jsonb_array_length(v_out->'addOns'->0->'targets') = 2,
    'T-READERS the editor payload lists both targets');
  v_out := public.issue_3281_attach_public_extras(json_build_object('tickets', json_build_array(
      json_build_object('id', v_c), json_build_object('id', v_d))))::jsonb;
  PERFORM pg_temp.ok(v_out->'tickets'->0->'extras'->0->>'id' = v_w::text
    AND v_out->'tickets'->1->'extras'->0->>'id' = v_w::text,
    'T-READERS the public attach step lists it under both tickets');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  v_lines := jsonb_build_array(
    jsonb_build_object('ticketTypeId',v_c,'quantity',1,
      'addOns',jsonb_build_array(jsonb_build_object('addOnId',v_w,'quantity',1))),
    jsonb_build_object('ticketTypeId',v_d,'quantity',1,
      'addOns',jsonb_build_array(jsonb_build_object('addOnId',v_w,'quantity',1))));
  v_quote := public.issue_3872_ticket_quote(v_event2,v_lines,
    ARRAY[v_e2_fri,v_e2_sat],NULL,NULL,NULL,'full',NULL,'buyer@example.test','+15555550932',NULL,NULL,false);
  v_created := public.biz_ticket_checkout_create_session(
    v_event2,NULL,'Buyer','buyer@example.test','+15555550932',false,v_lines,
    'ticket_checkout:v2:'||v_event2::text||':'||v_attempt::text,
    now()+interval '15 minutes',0,'full',ARRAY[v_e2_fri,v_e2_sat],NULL,NULL,NULL,NULL,v_quote->>'quoteDigest');
  v_session := (v_created->>'checkoutSessionId')::uuid;
  PERFORM pg_temp.ok(public.issue_3281_add_on_taken(v_w,NULL,NULL) = 2
    AND public.issue_1930_ticket_session_authorized(v_session, v_event2),
    'T-READERS one add-on held with C and D counts against its one stock, and the session is authorised');
  UPDATE public.ticket_add_ons SET quantity_total = 1, updated_at = now() WHERE id = v_w;
  PERFORM pg_temp.ok(NOT public.issue_1930_ticket_session_authorized(v_session, v_event2),
    'T-READERS with one place left, the two holds no longer fit the one stock');
  UPDATE public.ticket_add_ons SET quantity_total = 2, updated_at = now() WHERE id = v_w;

  -- ── T-DOOR ──────────────────────────────────────────────────────────────
  INSERT INTO public.orders(id,event_id,total_cents,currency,payment_status,
    stripe_payment_intent_id,stripe_charge_id,source)
    VALUES (v_order,v_event2,1500,'USD','paid','pi-s8-door','ch-s8-door','legacy');
  INSERT INTO public.order_add_on_line_items(order_id,ticket_add_on_id,ticket_type_id,parent_kind,
    add_on_name_at_order,ticket_type_name_at_order,quantity,unit_price_cents,total_cents)
    VALUES (v_order,v_w,v_d,'ticket_type','Shared tote','Shared D',1,500,500);
  v_out := public.issue_3281_door_order_extras(v_owner, v_event2, ARRAY[v_order]);
  PERFORM pg_temp.ok(v_out->v_order::text->0->>'name' = 'Shared tote'
    AND (v_out->v_order::text->0->>'quantity')::integer = 1,
    'T-DOOR the door lists the order''s add-on line');

  -- ── T-STRIP ─────────────────────────────────────────────────────────────
  INSERT INTO public.ticket_add_ons(id,event_id,name,price_cents,quantity_total,is_unlimited,max_per_ticket,
    valid_occurrence_keys)
    VALUES (v_strip,v_event,'Fri and Sun parking',300,NULL,true,1,ARRAY['fri','sun']);
  INSERT INTO public.ticket_add_on_links(add_on_id,event_id,target_kind,ticket_type_id) VALUES
    (v_strip,v_event,'ticket_type',v_p),(v_strip,v_event,'ticket_type',v_q);
  UPDATE public.event_dates SET occurrence_key = 'mon' WHERE id = v_sun;
  PERFORM public.issue_3281_strip_removed_days(v_event);
  PERFORM pg_temp.ok((SELECT valid_occurrence_keys FROM public.ticket_add_ons WHERE id = v_strip) = ARRAY['fri'],
    'T-STRIP a removed date comes off a shared add-on found by its offering');
END;
$test$;

ROLLBACK;
