-- #1857 PostgreSQL 17 migration contract. Executed after the complete migration chain in CI.
BEGIN;

DO $test$
DECLARE
  v_definition text;
  v_expected record;
  v_message text;
BEGIN
  IF to_regprocedure('public.submit_event_rsvp(uuid,uuid,text,text,text,text,integer,jsonb,text,text)') IS NULL
     OR to_regprocedure('public.submit_event_rsvp_with_delivery(uuid,uuid,text,text,text,text,integer,jsonb,text,text)') IS NULL
     OR to_regprocedure('public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)') IS NULL
     OR to_regprocedure('public.pg_finalize_guest_reservation(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'issue_1857_expected_signature_missing';
  END IF;
  IF to_regprocedure('public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'issue_1857_old_guest_reservation_signature_survived';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname='pg_create_guest_reservation')<>1 THEN
    RAISE EXCEPTION 'issue_1857_guest_reservation_overload_count_changed';
  END IF;
  IF has_function_privilege('anon','public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.pg_create_guest_reservation(uuid,timestamptz,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'issue_1857_guest_reservation_acl_changed';
  END IF;

  -- A 17-value call must resolve to the sole 18-argument function through its
  -- defaulted country argument. NULL required inputs then fail inside that
  -- function with its stable validation error, proving dispatch reached it.
  BEGIN
    PERFORM public.pg_create_guest_reservation(
      NULL::uuid,NULL::timestamptz,NULL::integer,NULL::text,NULL::text,
      NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::integer,
      NULL::character,NULL::text,NULL::text,NULL::text,NULL::text,NULL::text,
      NULL::text
    );
    RAISE EXCEPTION 'issue_1857_old_shape_call_unexpectedly_returned';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    GET STACKED DIAGNOSTICS v_message=MESSAGE_TEXT;
    IF v_message<>'invalid_input' THEN
      RAISE EXCEPTION 'issue_1857_old_shape_call_wrong_error:%',v_message;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('event_rsvps','guest_phone_country_iso'),
      ('event_rsvp_guests','phone_country_iso'),
      ('reservations','guest_phone_country_iso'),
      ('reservation_checkout_sessions','buyer_phone_country_iso'),
      ('brand_person_contact_method_sources','phone_country_iso')
    ) AS expected(table_name,column_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema='public' AND c.table_name=expected.table_name AND c.column_name=expected.column_name
    )
  ) THEN RAISE EXCEPTION 'issue_1857_evidence_column_missing'; END IF;

  v_definition := pg_get_functiondef('public.pg_finalize_guest_reservation(uuid,text)'::regprocedure);
  IF position('v_session.buyer_phone_country_iso' in v_definition)=0
     OR position('EXCEPTION WHEN unique_violation' in v_definition)=0 THEN
    RAISE EXCEPTION 'issue_1857_finalizer_durability_missing';
  END IF;

  IF position('phoneCountryIso' in pg_get_functiondef('public.issue_1770_enqueue_source()'::regprocedure))=0 THEN
    RAISE EXCEPTION 'issue_1857_iso_revision_missing';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('issue_1770_event_rsvp_ingest','issue_1770_rsvp_plus_one_ingest','issue_1770_order_ingest','issue_1770_ticket_ingest') AND NOT tgisinternal) <> 4 THEN
    RAISE EXCEPTION 'issue_1857_trigger_count_changed';
  END IF;

  -- Each exact definition fingerprint is read back from PG17. Deliberately
  -- mutate search_path inside a subtransaction, prove the guard fails, then
  -- let the exception handler roll the mutation back before the next case.
  FOR v_expected IN SELECT * FROM (VALUES
    -- #4508 last-writes submit_event_rsvp (20281119014508): number-only plus-ones,
    -- the server plus-one limit, own/duplicate/listed/released refusals, the
    -- 24-hour inviter cap, and guest rows kept across a re-submit; the wave A
    -- rework adds friend guests by account, signed-out caps per address,
    -- per-number holds and willText. The second rework gives a signed-out
    -- caller one refusal code and no account or reason, locks each guest
    -- number before counting it, and holds texts past the signed-out daily
    -- ceiling. The third rework (2026-11-19) answers a signed-out caller's
    -- already-listed or released number like a new one (no row, no guest id),
    -- and counts the signed-out ceiling under a lock. Fix round 4
    -- (2026-11-19): a plus-one needs a signed-in inviter (signed-out guests
    -- refused after the #1902 boundary), an own RSVP replaces an unclaimed
    -- guest row of the same account, the inviter's cap is serialized by a
    -- lock, and removed claimed guests are listed for a notice. Fix round 6
    -- (2026-11-19): round 5's claim at submit for old-contract guests is
    -- removed; no guest is claimed at submit, whatever the payload shape.
    -- Fix round 8 (2026-11-19): the answer's displayName for a guest is only a
    -- real name (matched account or typed), never "<Inviter>'s guest".
    -- 20290410004508 last-writes it: a signed-out inviter may bring guests by
    -- number, one answer for every number, with a limit per person.
    -- The #1857 phone authority lines are unchanged.
    ('public.submit_event_rsvp(uuid,uuid,text,text,text,text,integer,jsonb,text,text)', 'ad82c8195335f0856ef888e1fe6b34fb'),
    -- #4063 last-writes this wrapper so approved RSVPs receive only a pass,
    -- while pending/other outcomes retain acknowledgement delivery.
    ('public.submit_event_rsvp_with_delivery(uuid,uuid,text,text,text,text,integer,jsonb,text,text)', 'c043d726559b59db1ea641ff4b5503de'),
    -- #4134 last-writes this function: its stale-stay raises use PT409, not 40001.
    ('public.issue_1388_create_stay_group(uuid,text,jsonb,bigint,uuid)', '284a54566e53f692dccdd48acff12b38'),
    -- [TEST-MOD-APPROVED #4188] #4188 last-writes this function to admit only
    -- explicitly venue-scoped reservation managers while preserving #4063's
    -- required-phone validation and the sealed SECURITY DEFINER definition.
    ('public.biz_reservation_create(uuid,timestamp with time zone,integer,text,text,text,text,uuid,text,text,text[],text)', '47541188f7264c097396e8d712ca91ea'),
    -- [TEST-MOD-APPROVED #4490] #4490 P5 last-writes both: the guest writer takes
    -- an optional table pick / seating area (two trailing defaulted args) under a
    -- venue table lock; the phone-country validation and grants are unchanged.
    -- [TEST-MOD-APPROVED #4490] fix round 1 (20281203214490) last-writes the guest
    -- writer: the slot is checked on its service day (a past-midnight time belongs
    -- to the evening before); phone-country validation and grants are unchanged.
    -- [TEST-MOD-APPROVED #4490] spec 07 B (20281203304490) last-writes the same
    -- signature so every positive table hold (not only per-guest holds) requires
    -- payment. Phone-country validation, SECURITY DEFINER and grants are unchanged.
    -- [TEST-MOD-APPROVED #3729] 20290101093729 last-writes the guest writer: a
    -- time that only a table group can seat needs the guest's table pick
    -- (table_pick_required). Phone-country validation and grants are unchanged.
    ('public.pg_create_guest_reservation(uuid,timestamp with time zone,integer,text,text,uuid,text,text,text,integer,character,text,text,text,text,text,text,text,uuid[],uuid)', '6e85508d938e0674e76f46ee17dbd60c'),
    ('public.pg_finalize_guest_reservation(uuid,text)', '277c7c86ee9d901dbbddf1c3991727f0'),
    -- 20270327001773_issue_1773_reservation_stay_ingest.sql is the legitimate current last writer of these two definitions.
    ('public.biz_resolve_brand_person_source(uuid,uuid,text,uuid,uuid,uuid,text,text,timestamp with time zone)', 'eddd993b656af66cd75f588a5df64b5f'),
    ('public.issue_1770_enqueue_source()', 'b6f76457afc333703f59d065cd4224ba')
  ) AS expected(signature,definition_md5) LOOP
    -- #1773 last-wrote biz_resolve_brand_person_source after #1857 (stay ingest).
    -- Skip that one 1857-era fingerprint when the 1773 body is live.
    IF v_expected.signature LIKE 'public.biz_resolve_brand_person_source(%'
       AND position('stay_reservation' in coalesce(pg_get_functiondef(to_regprocedure(v_expected.signature)), '')) > 0 THEN
      CONTINUE;
    END IF;
    -- #1773 also last-wrote issue_1770_enqueue_source (reservation ingest).
    IF v_expected.signature = 'public.issue_1770_enqueue_source()'
       AND position('issue_1773_ingest_enqueue_failed' in coalesce(pg_get_functiondef(to_regprocedure(v_expected.signature)), '')) > 0 THEN
      CONTINUE;
    END IF;
    IF md5(pg_get_functiondef(to_regprocedure(v_expected.signature)))<>v_expected.definition_md5 THEN
      RAISE EXCEPTION 'issue_1857_pg17_fingerprint_baseline_failed:%',v_expected.signature;
    END IF;
    BEGIN
      EXECUTE 'ALTER FUNCTION '||v_expected.signature||' SET search_path TO issue_1857_deliberate_drift';
      IF md5(pg_get_functiondef(to_regprocedure(v_expected.signature)))<>v_expected.definition_md5 THEN
        RAISE EXCEPTION USING ERRCODE='P1857',MESSAGE='issue_1857_post_definition_drift';
      END IF;
      RAISE EXCEPTION 'issue_1857_function_mutation_survived:%',v_expected.signature;
    EXCEPTION WHEN SQLSTATE 'P1857' THEN NULL;
    END;
    IF md5(pg_get_functiondef(to_regprocedure(v_expected.signature)))<>v_expected.definition_md5 THEN
      RAISE EXCEPTION 'issue_1857_function_mutation_not_rolled_back:%',v_expected.signature;
    END IF;
  END LOOP;

  -- [TEST-MOD-APPROVED #4508] #4508 (S3) is the current last writer of the
  -- worker's derived entry point: re-created from 20270305001770 with only the
  -- rsvp_plus_one SELECT changed (no account and no server-resolved friend
  -- number before the plus-one claims). The fingerprint HAD to move; the
  -- deliberate-drift self-test below still proves it moves with the body.
  IF md5(pg_get_functiondef('public.biz_resolve_brand_person_source_derived(text,uuid)'::regprocedure))<>'20aebc0302940997a7ad90c992f7c1e2' THEN
    RAISE EXCEPTION 'issue_1857_derived_fingerprint_baseline_failed';
  END IF;
  BEGIN
    ALTER FUNCTION public.biz_resolve_brand_person_source_derived(text,uuid) SET search_path TO issue_1857_deliberate_drift;
    IF md5(pg_get_functiondef('public.biz_resolve_brand_person_source_derived(text,uuid)'::regprocedure))<>'20aebc0302940997a7ad90c992f7c1e2' THEN
      RAISE EXCEPTION USING ERRCODE='P1857',MESSAGE='issue_1857_derived_definition_changed';
    END IF;
    RAISE EXCEPTION 'issue_1857_derived_mutation_survived';
  EXCEPTION WHEN SQLSTATE 'P1857' THEN NULL;
  END;

  BEGIN
    ALTER TRIGGER issue_1770_event_rsvp_ingest ON public.event_rsvps RENAME TO issue_1857_deliberate_drift;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='issue_1770_event_rsvp_ingest' AND NOT tgisinternal) THEN
      RAISE EXCEPTION USING ERRCODE='P1857',MESSAGE='issue_1857_trigger_definition_changed';
    END IF;
    RAISE EXCEPTION 'issue_1857_trigger_mutation_survived';
  EXCEPTION WHEN SQLSTATE 'P1857' THEN NULL;
  END;

  BEGIN
    ALTER TABLE public.event_rsvps DROP CONSTRAINT event_rsvps_guest_phone_country_iso_check;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='event_rsvps_guest_phone_country_iso_check') THEN
      RAISE EXCEPTION USING ERRCODE='P1857',MESSAGE='issue_1857_schema_postcondition_failed';
    END IF;
    RAISE EXCEPTION 'issue_1857_schema_mutation_survived';
  EXCEPTION WHEN SQLSTATE 'P1857' THEN NULL;
  END;

  BEGIN
    REVOKE EXECUTE ON FUNCTION public.submit_event_rsvp(uuid,uuid,text,text,text,text,integer,jsonb,text,text) FROM service_role;
    IF NOT has_function_privilege('service_role','public.submit_event_rsvp(uuid,uuid,text,text,text,text,integer,jsonb,text,text)','EXECUTE') THEN
      RAISE EXCEPTION USING ERRCODE='P1857',MESSAGE='issue_1857_acl_postcondition_failed';
    END IF;
    RAISE EXCEPTION 'issue_1857_acl_mutation_survived';
  EXCEPTION WHEN SQLSTATE 'P1857' THEN NULL;
  END;
END $test$;

ROLLBACK;
