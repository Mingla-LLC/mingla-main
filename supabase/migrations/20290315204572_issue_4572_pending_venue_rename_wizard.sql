-- #4572 — Admin (or the brand owner) can rename a new pending venue: its name
-- and web address (slug). The venue's type is locked once it has features.
--
-- Invariants: I-4572-PENDING-VENUE-WIZARD-RENAME and I-4572-PENDING-VENUE-STILL-REFUSED, declared beside
-- their enforcing suite issue_4572_pending_venue_rename_wizard.implementor.pg17.test.sql.
--
-- Why. #2099's correction tool refused every venue the wizard makes: the
-- wizard requires a cover (POOL_INELIGIBLE), always writes features and a
-- price range (DEPENDENCY_NOT_EMPTY), and creates reservation settings only
-- when table reservations are switched on (the tool demanded exactly one row).
-- No correction has ever succeeded in production.
--
-- What changes (R1-R5 of the approved spec, as exact text rewrites):
--   R1  cover, poster and theme no longer refuse (preview and correct). The
--       writer never writes them and their storage keys never contain the
--       slug or venue id. A video cover still leaves an event_cover_video_jobs
--       row, which stays a disallowed lane.
--   R2  venue_features, place_discovery_price_ranges and
--       place_discovery_price_range_revisions become allowed baseline lanes
--       in issue_2099_pending_venue_dependency_inventory, only while every row
--       is this venue's and brand's (at most one price range, active and
--       business_authored, no reconciliation_id); their rows join the state
--       fingerprint.
--   R3  reservation settings are 0 or 1 rows (if present: same brand and
--       pool); a missing row is recorded as null in the audit.
--   R4  correct returns CATEGORY_LOCKED when the type would change and any
--       venue_features row exists; preview returns category_locked.
--   R5  a correction that keeps the type no longer resets reservation
--       settings or availability (that reset switched table reservations off
--       through the #4490 mirror trigger); rollback restores them only when
--       the forward correction changed them; the result's reset flags say
--       what actually changed.
--
-- This file is the current #2099 pin owner (it supersedes 20290315184943). The
-- dependency schema is unchanged (no table or column added), so the pin stays
-- bbc5f6c1...f191c80. It carries every earlier pin owner's rewrites (pin,
-- nine venue types, Google place-type mapping) so the #2099 workflow's D4 step
-- can replay the original, #2855 and this file alone and reach the same
-- definitions. Before any rewrite each function body's md5 must be one this
-- file was reviewed against: production's live body (read 2026-12-22), the
-- body the #2099 workflow's D4 replay leaves (original then #2855), or this
-- file's own result (a re-run). Every rewrite is exact: a fragment already in its new form is
-- left alone, an old fragment is replaced only when it occurs the reviewed
-- number of times, and any other definition is refused. Idempotent.
--
-- Reverse (local use only): re-apply 20290315184943_issue_4943_venue_dependency_repin.sql
-- after re-applying 20270418002099 and 20270610002855 (they restore the old bodies).
--
BEGIN;

DO $issue_4572_pending_venue_rename_wizard$
DECLARE
  -- The reviewed dependency-schema value, unchanged from 20290315184943 and
  -- equal to production's live value read 2026-12-22.
  v_expected constant text := 'bbc5f6c17f027971779cd5cfcc75998255ef234dff641ce32c8470852f191c80';
  v_old_pins constant text[] := ARRAY[
    '(''52f4624c994529d2e63b8f70b79a3fcf'' || ''e28f3ff90dafe300bc45439e37cd2921'')',
    '(''91042e6f4a170c709d016d9a598d0fae'' || ''a36b280486bf634226a24cbbae34d415'')',
    '(''0b2f6691528759d391240f966a45b350'' || ''ef523b38eaa40598f6a0ab99fc149711'')',
    '(''957efbc24ad78cc3ae5e0d5bf79162c8'' || ''caa6b36c39d215721dde27b47d07a47a'')',
    '(''605e626794ad2ae7b563567192151360'' || ''0ee5edc8efd1cd1376482a4ed728c0d2'')',
    '(''e52c7f88bca9e64e6b70b426f4bd2933'' || ''02f34f7b7b55d1acf9bf996a1dcacb37'')',
    '(''ab750f8323008afae8076dedc3a30de0'' || ''357431d945a9a65662d534b4b6ce755f'')',
    '(''ea061db24e8b6fab2f80c25a61a07aeb'' || ''17b730b09f88cfa394a00b6b5d218304'')',
    '(''1af08ee123350acaba09584d58b81bcd'' || ''f0ac7dd158a37d9131fc63e279bbba77'')',
    '(''7523789ee37ffa086988e13498ab9422'' || ''555f4d44280e5f3603de613597296785'')',
    '(''ea9536d8e1ad3044e650a66e560015fc'' || ''9e850458a5c0d1a52b4cd971f4220305'')',
    '(''ddb56bf5b2b14f26485be131f6ab0c61'' || ''4d03df9dd493d2332069f16851664464'')'
  ];
  v_old_category_check constant text :=
    'IF p_new_category NOT IN (''restaurant'',''play'',''creative_and_arts'',''stay'') THEN';
  v_new_category_check constant text :=
    'IF p_new_category NOT IN (''restaurant'',''play'',''creative_and_arts'',''stay'',''bar_lounge'',''club'',''cafe'',''event_space'',''coworking'') THEN';
  v_old_type_case constant text :=
    'WHEN ''creative_and_arts'' THEN ''art_gallery'' ELSE ''lodging'' END,';
  v_new_type_case constant text :=
    'WHEN ''creative_and_arts'' THEN ''art_gallery'' WHEN ''bar_lounge'' THEN ''bar'' WHEN ''club'' THEN ''night_club'' WHEN ''cafe'' THEN ''cafe'' WHEN ''event_space'' THEN ''event_venue'' WHEN ''coworking'' THEN ''coworking_space'' ELSE ''lodging'' END,';
  v_old_types_case constant text :=
    'WHEN ''creative_and_arts'' THEN ARRAY[''art_gallery'',''point_of_interest''] ELSE ARRAY[''lodging'',''point_of_interest'',''establishment''] END';
  v_new_types_case constant text :=
    'WHEN ''creative_and_arts'' THEN ARRAY[''art_gallery'',''point_of_interest''] WHEN ''bar_lounge'' THEN ARRAY[''bar'',''point_of_interest''] WHEN ''club'' THEN ARRAY[''night_club'',''point_of_interest''] WHEN ''cafe'' THEN ARRAY[''cafe'',''food'',''point_of_interest''] WHEN ''event_space'' THEN ARRAY[''event_venue'',''point_of_interest''] WHEN ''coworking'' THEN ARRAY[''coworking_space'',''point_of_interest''] ELSE ARRAY[''lodging'',''point_of_interest'',''establishment''] END';
  -- R1-R5: (function, rewrite, old text, new text, reviewed occurrences).
  v_frag_fn constant text[] := ARRAY['inventory','inventory','inventory','inventory','preview','preview','preview','correct','correct','correct','correct','correct','correct','correct'];
  v_frag_name constant text[] := ARRAY['r2_declare','r2_classification','r2_labels','r2_state_fingerprint','r1_cover_theme','r3_settings_optional','r4_category_locked','r1_cover_theme','r3_settings_optional','r4_category_locked','r3_settings_json_null','r5_rollback_restore_only_changed','r5_forward_reset_only_on_type_change','r5_truthful_reset_result'];
  v_frag_n constant integer[] := ARRAY[1,1,1,1,1,1,1,1,1,1,2,1,1,1];
  v_frag_old constant text[] := ARRAY[
$o01$  v_count bigint;
  v_lanes jsonb$o01$,
$o02$    v_classification := CASE
      WHEN r.relname IN ('brand_hours','brand_place_pipeline_state','venue_availability_config','venue_reservation_settings') THEN 'allowed_baseline'
      WHEN r.relname='venue_listings' THEN 'identity_self'
      ELSE 'disallowed' END;
$o02$,
$o03$      WHEN 'venue_reservation_settings' THEN 'required_reservation_settings'
      WHEN 'venue_listings' THEN 'other_venue_identity'$o03$,
$o04$      'reservation_settings',(SELECT to_jsonb(s) FROM public.venue_reservation_settings s WHERE s.venue_id=p_venue_id),
      'lanes',v_lanes)$o04$,
$o05$     OR v_venue.duplicate_of_venue_id IS NOT NULL OR v_venue.cover_media_url IS NOT NULL
     OR v_venue.cover_media_poster_url IS NOT NULL OR v_venue.theme_color_override IS NOT NULL
     OR v_venue.theme_font_override IS NOT NULL OR v_venue.theme_animation_override IS NOT NULL THEN v_code:='POOL_INELIGIBLE';$o05$,
$o06$    OR (SELECT count(*) FROM public.venue_reservation_settings WHERE venue_id=v_venue.id AND brand_id=v_venue.brand_id AND place_pool_id=v_venue.place_pool_id)<>1)$o06$,
$o07$    'dependency_counts',v_inv->'lanes','safe_fields',to_jsonb(v_sensitive));$o07$,
$o08$  IF v_venue.rejection_reason IS NOT NULL OR v_venue.marked_called_at IS NOT NULL OR v_venue.duplicate_of_venue_id IS NOT NULL
    OR v_venue.cover_media_url IS NOT NULL OR v_venue.cover_media_poster_url IS NOT NULL OR v_venue.theme_color_override IS NOT NULL
    OR v_venue.theme_font_override IS NOT NULL OR v_venue.theme_animation_override IS NOT NULL OR v_venue.place_pool_id IS NULL
$o08$,
$o09$    OR v_settings.venue_id IS NULL OR v_settings.brand_id<>v_venue.brand_id OR v_settings.place_pool_id<>v_pool.id
$o09$,
$o10$  IF cardinality(v_sensitive)>0 THEN RETURN jsonb_build_object('ok',false,'code','SENSITIVE_STATE_NOT_EMPTY','safe_fields',to_jsonb(v_sensitive)); END IF;
  IF p_mode='forward' AND p_new_category='stay'$o10$,
$o11$    'settings',to_jsonb(v_settings)-ARRAY['brand_id','place_pool_id','venue_id','created_at'],$o11$,
$o12$    UPDATE public.venue_reservation_settings SET reservations_enabled=(v_old#>>'{settings,reservations_enabled}')::boolean,fee_enabled=(v_old#>>'{settings,fee_enabled}')::boolean,
      fee_amount_cents=(v_old#>>'{settings,fee_amount_cents}')::integer,fee_currency=v_old#>>'{settings,fee_currency}',fee_refundable=(v_old#>>'{settings,fee_refundable}')::boolean,
      cancel_cutoff_hours=(v_old#>>'{settings,cancel_cutoff_hours}')::integer,no_show_fee_policy=v_old#>>'{settings,no_show_fee_policy}',
      pass_fee_override=(v_old#>>'{settings,pass_fee_override}')::boolean,pass_tax_override=(v_old#>>'{settings,pass_tax_override}')::boolean WHERE venue_id=v_venue.id;
    UPDATE public.venue_availability_config SET service_periods=v_old#>'{availability,service_periods}',turn_times=v_old#>'{availability,turn_times}',
      buffer_minutes=(v_old#>>'{availability,buffer_minutes}')::integer,max_reservations_per_slot=(v_old#>>'{availability,max_reservations_per_slot}')::integer,
      slot_granularity_minutes=(v_old#>>'{availability,slot_granularity_minutes}')::integer,advance_window_days=(v_old#>>'{availability,advance_window_days}')::integer,
      min_notice_minutes=(v_old#>>'{availability,min_notice_minutes}')::integer WHERE venue_id=v_venue.id;
$o12$,
$o13$    UPDATE public.venue_reservation_settings SET reservations_enabled=false,fee_enabled=false,fee_amount_cents=NULL,fee_currency=NULL,fee_refundable=true,
      cancel_cutoff_hours=24,no_show_fee_policy='forfeit',pass_fee_override=NULL,pass_tax_override=NULL WHERE venue_id=v_venue.id;
    UPDATE public.venue_availability_config SET service_periods='[]',turn_times='{}',buffer_minutes=0,max_reservations_per_slot=NULL,
      slot_granularity_minutes=15,advance_window_days=30,min_notice_minutes=0 WHERE venue_id=v_venue.id;
$o13$,
$o14$'reset',jsonb_build_object('pipeline',true,'reservations',true,'availability',true));$o14$
  ];
  v_frag_new constant text[] := ARRAY[
$n01$  v_count bigint;
  v_foreign bigint;
  v_lanes jsonb$n01$,
$n02$    v_classification := CASE
      WHEN r.relname IN ('brand_hours','brand_place_pipeline_state','venue_availability_config','venue_reservation_settings') THEN 'allowed_baseline'
      WHEN r.relname IN ('venue_features','place_discovery_price_ranges','place_discovery_price_range_revisions') THEN 'wizard_setup'
      WHEN r.relname='venue_listings' THEN 'identity_self'
      ELSE 'disallowed' END;
    -- #4572 R2: the venue wizard's own setup rows (features, one price range and
    -- its history) are allowed only while every row is this venue's and this
    -- brand's, with at most one price range (active and host-authored) and no
    -- Admin currency reconciliation. Anything else in these lanes stays
    -- disallowed.
    IF v_classification='wizard_setup' THEN
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE (%s) AND NOT COALESCE((%s),false)',r.nspname,r.relname,v_where,
        CASE r.relname
          WHEN 'venue_features' THEN 'venue_id = $1 AND brand_id = $3'
          WHEN 'place_discovery_price_ranges' THEN 'venue_id = $1 AND place_pool_id = $2 AND brand_id = $3 AND status = ''active'' AND source_type = ''business_authored'''
          ELSE 'brand_id = $3 AND reconciliation_id IS NULL' END)
        INTO v_foreign USING p_venue_id,p_place_pool_id,(SELECT v.brand_id FROM public.venue_listings v WHERE v.id=p_venue_id);
      v_classification := CASE WHEN v_foreign=0 AND (r.relname<>'place_discovery_price_ranges' OR v_count<=1)
        THEN 'allowed_baseline' ELSE 'disallowed' END;
    END IF;
$n02$,
$n03$      WHEN 'venue_reservation_settings' THEN 'required_reservation_settings'
      WHEN 'venue_features' THEN 'required_features'
      WHEN 'place_discovery_price_ranges' THEN 'required_price_range'
      WHEN 'place_discovery_price_range_revisions' THEN 'price_range_history'
      WHEN 'venue_listings' THEN 'other_venue_identity'$n03$,
$n04$      'reservation_settings',(SELECT to_jsonb(s) FROM public.venue_reservation_settings s WHERE s.venue_id=p_venue_id),
      'features',COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.feature_key) FROM public.venue_features f WHERE f.venue_id=p_venue_id),'[]'::jsonb),
      'price_ranges',COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.place_pool_id) FROM public.place_discovery_price_ranges x WHERE x.venue_id=p_venue_id OR x.place_pool_id=p_place_pool_id),'[]'::jsonb),
      'price_range_revisions',COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at,x.id) FROM public.place_discovery_price_range_revisions x WHERE x.place_pool_id=p_place_pool_id),'[]'::jsonb),
      'lanes',v_lanes)$n04$,
$n05$     OR v_venue.duplicate_of_venue_id IS NOT NULL THEN v_code:='POOL_INELIGIBLE';$n05$,
$n06$    OR (SELECT count(*) FROM public.venue_reservation_settings WHERE venue_id=v_venue.id)>1
    OR EXISTS (SELECT 1 FROM public.venue_reservation_settings WHERE venue_id=v_venue.id
      AND (brand_id IS DISTINCT FROM v_venue.brand_id OR place_pool_id IS DISTINCT FROM v_venue.place_pool_id)))$n06$,
$n07$    'dependency_counts',v_inv->'lanes','safe_fields',to_jsonb(v_sensitive),
    'category_locked',EXISTS (SELECT 1 FROM public.venue_features f WHERE f.venue_id=v_venue.id));$n07$,
$n08$  IF v_venue.rejection_reason IS NOT NULL OR v_venue.marked_called_at IS NOT NULL OR v_venue.duplicate_of_venue_id IS NOT NULL
    OR v_venue.place_pool_id IS NULL
$n08$,
$n09$    OR (v_settings.venue_id IS NOT NULL AND (v_settings.brand_id IS DISTINCT FROM v_venue.brand_id OR v_settings.place_pool_id IS DISTINCT FROM v_pool.id))
$n09$,
$n10$  IF cardinality(v_sensitive)>0 THEN RETURN jsonb_build_object('ok',false,'code','SENSITIVE_STATE_NOT_EMPTY','safe_fields',to_jsonb(v_sensitive)); END IF;
  -- #4572 R4: once a venue has features its type is locked here. A type change
  -- rewrites feature rows (stays, room service) that this audit does not capture.
  IF p_new_category IS DISTINCT FROM v_venue.venue_category
    AND EXISTS (SELECT 1 FROM public.venue_features f WHERE f.venue_id=v_venue.id)
    THEN RETURN jsonb_build_object('ok',false,'code','CATEGORY_LOCKED'); END IF;
  IF p_mode='forward' AND p_new_category='stay'$n10$,
$n11$    'settings',CASE WHEN v_settings.venue_id IS NULL THEN NULL ELSE to_jsonb(v_settings)-ARRAY['brand_id','place_pool_id','venue_id','created_at'] END,$n11$,
$n12$    -- #4572 R5: restore reservations and availability only when the forward
    -- correction changed them.
    IF v_source.before_state->'settings' IS DISTINCT FROM v_source.after_state->'settings' THEN
      UPDATE public.venue_reservation_settings SET reservations_enabled=(v_old#>>'{settings,reservations_enabled}')::boolean,fee_enabled=(v_old#>>'{settings,fee_enabled}')::boolean,
        fee_amount_cents=(v_old#>>'{settings,fee_amount_cents}')::integer,fee_currency=v_old#>>'{settings,fee_currency}',fee_refundable=(v_old#>>'{settings,fee_refundable}')::boolean,
        cancel_cutoff_hours=(v_old#>>'{settings,cancel_cutoff_hours}')::integer,no_show_fee_policy=v_old#>>'{settings,no_show_fee_policy}',
        pass_fee_override=(v_old#>>'{settings,pass_fee_override}')::boolean,pass_tax_override=(v_old#>>'{settings,pass_tax_override}')::boolean WHERE venue_id=v_venue.id;
    END IF;
    IF v_source.before_state->'availability' IS DISTINCT FROM v_source.after_state->'availability' THEN
      UPDATE public.venue_availability_config SET service_periods=v_old#>'{availability,service_periods}',turn_times=v_old#>'{availability,turn_times}',
        buffer_minutes=(v_old#>>'{availability,buffer_minutes}')::integer,max_reservations_per_slot=(v_old#>>'{availability,max_reservations_per_slot}')::integer,
        slot_granularity_minutes=(v_old#>>'{availability,slot_granularity_minutes}')::integer,advance_window_days=(v_old#>>'{availability,advance_window_days}')::integer,
        min_notice_minutes=(v_old#>>'{availability,min_notice_minutes}')::integer WHERE venue_id=v_venue.id;
    END IF;
$n12$,
$n13$    -- #4572 R5: reservations and availability follow the type, so a name or web
    -- address correction leaves them (and the table reservations feature) alone.
    IF p_new_category IS DISTINCT FROM v_venue.venue_category THEN
      UPDATE public.venue_reservation_settings SET reservations_enabled=false,fee_enabled=false,fee_amount_cents=NULL,fee_currency=NULL,fee_refundable=true,
        cancel_cutoff_hours=24,no_show_fee_policy='forfeit',pass_fee_override=NULL,pass_tax_override=NULL WHERE venue_id=v_venue.id;
      UPDATE public.venue_availability_config SET service_periods='[]',turn_times='{}',buffer_minutes=0,max_reservations_per_slot=NULL,
        slot_granularity_minutes=15,advance_window_days=30,min_notice_minutes=0 WHERE venue_id=v_venue.id;
    END IF;
$n13$,
$n14$'reset',jsonb_build_object('pipeline',true,'reservations',v_before->'settings' IS DISTINCT FROM v_after->'settings','availability',v_before->'availability' IS DISTINCT FROM v_after->'availability'));$n14$
  ];
  -- Reviewed md5(prosrc) per function: production live, the D4 replay state,
  -- and this file's own result.
  v_inventory_md5 constant text[] := ARRAY['9e0d336c903a4685c0f234ff2499c9a7','f9501afc376d41536796c06c0840dc1b'];
  v_preview_md5 constant text[] := ARRAY['d7618762dd963f201df7d214120597d5','78f65b2a28cf1b168580cbec61014595','0cb6c8c56c8d3647ab44a133225045ae'];
  v_correct_md5 constant text[] := ARRAY['6c79b6170f47f87f146007392261b583','79a3b56a010bacf1da53b78c090ce957','c7417088d09b29b2c70c2d91cccb6650'];
  v_md5 text;
  v_function_prefix constant text := 'CREATE OR REPLACE FUNCTION ';
  v_preview constant regprocedure := 'public.preview_pending_venue_identity_correction(uuid)'::regprocedure;
  v_correct constant regprocedure := 'public.correct_pending_venue_identity(uuid,uuid,uuid,timestamptz,text,text,text,text,text,text,text,uuid,text,text,text,uuid)'::regprocedure;
  v_inventory constant regprocedure := 'public.issue_2099_pending_venue_dependency_inventory(uuid,uuid)'::regprocedure;
  v_oid regprocedure;
  v_fn text;
  v_definition text;
  v_rewritten text;
  v_old_count integer;
  v_new_count integer;
  v_pin text;
  v_live text;
  v_new_pin text;
  v_i integer;
BEGIN
  v_live := public.issue_2099_pending_venue_dependency_inventory(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '00000000-0000-0000-0000-000000000002'::uuid
  ) ->> 'schema_fingerprint';
  IF v_live IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'issue_4572_pending_venue_schema_unreviewed:%', v_live;
  END IF;
  v_new_pin := pg_catalog.format('(''%s'' || ''%s'')', left(v_live, 32), substr(v_live, 33));

  -- Refuse any body this file was not reviewed against, before rewriting.
  FOREACH v_oid IN ARRAY ARRAY[v_inventory, v_preview, v_correct] LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS NULL OR NOT v_md5 = ANY (CASE v_oid WHEN v_inventory THEN v_inventory_md5
        WHEN v_preview THEN v_preview_md5 ELSE v_correct_md5 END) THEN
      RAISE EXCEPTION 'issue_4572_pending_venue_body_unreviewed:%:%', v_oid, v_md5;
    END IF;
  END LOOP;

  FOREACH v_oid IN ARRAY ARRAY[v_inventory, v_preview, v_correct] LOOP
    v_fn := CASE v_oid WHEN v_inventory THEN 'inventory' WHEN v_preview THEN 'preview' ELSE 'correct' END;
    SELECT pg_get_functiondef(v_oid) INTO v_definition;
    IF left(v_definition, length(v_function_prefix)) <> v_function_prefix THEN
      RAISE EXCEPTION 'issue_4572_pending_venue_rpc_definition_unreviewed:%', v_oid;
    END IF;
    v_rewritten := v_definition;

    IF v_fn <> 'inventory' THEN
      -- The pin: exactly one known pin (old or new) per RPC.
      v_old_count := 0;
      FOREACH v_pin IN ARRAY v_old_pins LOOP
        v_old_count := v_old_count + (length(v_rewritten) - length(replace(v_rewritten, v_pin, ''))) / length(v_pin);
        v_rewritten := replace(v_rewritten, v_pin, v_new_pin);
      END LOOP;
      v_new_count := (length(v_definition) - length(replace(v_definition, v_new_pin, ''))) / length(v_new_pin);
      IF v_old_count + v_new_count <> 1 THEN
        RAISE EXCEPTION 'issue_4572_pending_venue_rpc_unreviewed:%:old=%:new=%', v_oid, v_old_count, v_new_count;
      END IF;
    ELSIF strpos(v_rewritten, 'bbc5f6c17f027971779cd5cfcc759982') > 0 THEN
      RAISE EXCEPTION 'issue_4572_pending_venue_inventory_pinned';
    END IF;

    -- The nine venue types (correction only), carried from the earlier owners.
    IF v_fn = 'correct' THEN
      IF strpos(v_rewritten, v_old_category_check) > 0 THEN
        v_rewritten := replace(v_rewritten, v_old_category_check, v_new_category_check);
      ELSIF strpos(v_rewritten, v_new_category_check) = 0 THEN
        RAISE EXCEPTION 'issue_4572_pending_venue_category_check_unreviewed';
      END IF;
      IF strpos(v_rewritten, v_old_type_case) > 0 THEN
        v_rewritten := replace(v_rewritten, v_old_type_case, v_new_type_case);
      ELSIF strpos(v_rewritten, v_new_type_case) = 0 THEN
        RAISE EXCEPTION 'issue_4572_pending_venue_type_case_unreviewed';
      END IF;
      IF strpos(v_rewritten, v_old_types_case) > 0 THEN
        v_rewritten := replace(v_rewritten, v_old_types_case, v_new_types_case);
      ELSIF strpos(v_rewritten, v_new_types_case) = 0 THEN
        RAISE EXCEPTION 'issue_4572_pending_venue_types_case_unreviewed';
      END IF;
    END IF;

    -- R1-R5: a fragment already in its new form (exactly the reviewed count)
    -- is left alone; otherwise its old form must occur exactly the reviewed
    -- count and is replaced; anything else is refused.
    FOR v_i IN 1 .. array_length(v_frag_fn, 1) LOOP
      CONTINUE WHEN v_frag_fn[v_i] <> v_fn;
      v_new_count := (length(v_rewritten) - length(replace(v_rewritten, v_frag_new[v_i], ''))) / length(v_frag_new[v_i]);
      v_old_count := (length(v_rewritten) - length(replace(v_rewritten, v_frag_old[v_i], ''))) / length(v_frag_old[v_i]);
      IF v_new_count = v_frag_n[v_i] AND v_old_count = 0 THEN
        CONTINUE;
      ELSIF v_new_count = 0 AND v_old_count = v_frag_n[v_i] THEN
        v_rewritten := replace(v_rewritten, v_frag_old[v_i], v_frag_new[v_i]);
      ELSE
        RAISE EXCEPTION 'issue_4572_pending_venue_rewrite_unreviewed:%:%:old=%:new=%',
          v_fn, v_frag_name[v_i], v_old_count, v_new_count;
      END IF;
    END LOOP;

    IF v_rewritten <> v_definition THEN
      EXECUTE pg_catalog.format(
        'CREATE OR REPLACE FUNCTION %s',
        substr(v_rewritten, length(v_function_prefix) + 1)
      );
    END IF;
  END LOOP;

  -- Security drift: both RPCs stay postgres-owned SECURITY DEFINER with the
  -- pinned search_path, callable by signed-in users only; the inventory helper
  -- stays postgres-owned SECURITY DEFINER with no application grant.
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_roles owner ON owner.oid = p.proowner
    WHERE p.oid IN (v_preview, v_correct) AND (
      owner.rolname <> 'postgres' OR NOT p.prosecdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
      OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('service_role', p.oid, 'EXECUTE')
      OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
    )
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_roles owner ON owner.oid = p.proowner
    WHERE p.oid = v_inventory AND (
      owner.rolname <> 'postgres' OR NOT p.prosecdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
      OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      OR has_function_privilege('service_role', p.oid, 'EXECUTE')
    )
  ) THEN
    RAISE EXCEPTION 'issue_4572_pending_venue_rpc_security_drift';
  END IF;
END;
$issue_4572_pending_venue_rename_wizard$;

COMMIT;
