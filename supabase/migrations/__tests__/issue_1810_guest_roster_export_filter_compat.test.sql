\set ON_ERROR_STOP on

DO $test$
DECLARE
  v_filter text;
  v_allowed text[] := ARRAY[
    'all','rsvpd','ticketed','not_yet','suppressed',
    'needs_attention','no_response','confirmed','checked_in','not_checked_in',
    'delivery_failed','removed','going','maybe','awaiting_approval','waitlisted',
    'declined','denied','bought_ticket','refunded','cancelled','transferred'
  ];
  v_definition text;
BEGIN
  -- Every allowed filter must pass validation. With no actor/event fixture the
  -- function then reaches its authorization boundary and fails 42501.
  FOREACH v_filter IN ARRAY v_allowed LOOP
    BEGIN
      PERFORM public.biz_export_brand_people(
        'offering_guest_roster',
        '18100000-0000-4000-8000-000000000001'::uuid,
        v_filter,NULL,'action_priority','{}'::jsonb,
        gen_random_uuid()
      );
      RAISE EXCEPTION 'issue_1810_expected_auth_failure:%',v_filter;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;

  BEGIN
    PERFORM public.biz_export_brand_people(
      'offering_guest_roster','18100000-0000-4000-8000-000000000001'::uuid,
      'invented_filter',NULL,'action_priority','{}'::jsonb,gen_random_uuid()
    );
    RAISE EXCEPTION 'issue_1810_unknown_filter_accepted';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  BEGIN
    PERFORM public.biz_export_brand_people(
      'brand_book',NULL,'no_response',NULL,'action_priority','{}'::jsonb,gen_random_uuid()
    );
    RAISE EXCEPTION 'issue_1810_roster_filter_leaked_to_brand_book';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  BEGIN
    PERFORM public.biz_export_brand_people(
      'offering_guest_roster','18100000-0000-4000-8000-000000000001'::uuid,
      'all',NULL,'action_priority','{"rawWhere":"true"}'::jsonb,gen_random_uuid()
    );
    RAISE EXCEPTION 'issue_1810_arbitrary_snapshot_accepted';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  SELECT pg_get_functiondef('public.biz_offering_guest_roster_export_rows(uuid)'::regprocedure)
    INTO v_definition;
  -- [TEST-MOD-APPROVED #1858] #873 replaced the retired provider stub. Preserve
  -- this boundary as a positive assertion over its projected, exportable rows.
  -- #3281 (Seth, decision 1a): the export rows reach the projection through
  -- issue_3281_roster_export_matches, and isExportable now gates contact only.
  -- [TEST-MOD-APPROVED #3281] #4987 (20290312003281_issue_3281_roster_export_followups)
  -- moved the rows, checks and sort out of biz_offering_guest_roster_export_rows
  -- into issue_3281_roster_export_rows_keyed; the old name is now a thin wrapper
  -- that strips the two internal keys. The boundary is unchanged, so follow the
  -- delegation and assert on the definition that does the work. The keyed
  -- function's own grant boundary is pinned below (service_role only).
  IF position('issue_3281_roster_export_rows_keyed' IN v_definition)>0 THEN
    v_definition:=v_definition||pg_get_functiondef('public.issue_3281_roster_export_rows_keyed(uuid)'::regprocedure);
  END IF;
  IF position('issue_3281_roster_export_matches' IN v_definition)>0 THEN
    v_definition:=v_definition||pg_get_functiondef('public.issue_3281_roster_export_matches(uuid)'::regprocedure);
  END IF;
  IF position('biz_guest_roster_project' IN v_definition)=0
     OR position('isExportable' IN v_definition)=0
     OR position('export_provider_not_ready' IN v_definition)>0 THEN
    RAISE EXCEPTION 'issue_1810_effective_export_provider_boundary_failed';
  END IF;

  -- [TEST-MOD-APPROVED #1858] Exact privilege signature follows the sole replacement RPC.
  IF has_function_privilege('anon','public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.biz_offering_guest_roster_export_rows(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.biz_offering_guest_roster_export_rows(uuid)','EXECUTE')
     -- [TEST-MOD-APPROVED #3281] the keyed rows function (#4987) carries the same boundary.
     OR has_function_privilege('anon','public.issue_3281_roster_export_rows_keyed(uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_3281_roster_export_rows_keyed(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.issue_3281_roster_export_rows_keyed(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'issue_1810_export_grant_boundary_failed';
  END IF;
END;
$test$;

SELECT 'issue_1810_guest_roster_export_filter_compat: PASS' AS result;
