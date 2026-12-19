\set ON_ERROR_STOP on
-- #4943 catalog guard: the six checkout functions keep the #4943 lock modes.
--
-- MINGLA-INVARIANT: I-CHECKOUT-LOCK-MODES | issue #4943 | checkout locks events FOR NO KEY UPDATE then brands FOR SHARE, never FOR UPDATE on either and never brand before event, so foreign-key inserts never wait on a checkout
-- invariant issue_4943_checkout_lock_modes: checkout paths lock events FOR NO KEY UPDATE then brands FOR SHARE (order unchanged from #2101 A3.1). They never take FOR UPDATE on events or brands, never UPDATE brands, and never lock brand-before-event. Writers of events/brands keep FOR UPDATE / UPDATE and therefore still conflict.
--
-- FAILS ON REVERT: re-applying supabase/migrations/__tests__/fixtures/issue_4943_pre_lock_bodies.sql
-- (events FOR UPDATE, brands FOR UPDATE) turns every check below red. The
-- behavioural proof is issue_4943_checkout_lock_order.implementor.pg17.test.sql.

DO $guard$
DECLARE
  v_fn text;
  v_def text;
  v_fail text := '';
  v_event_pos int;
  v_brand_pos int;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_2101_ticket_checkout_access_decision(uuid,uuid,text,bigint,uuid,bigint)',
    'public.biz_ticket_checkout_create_session(uuid,uuid,text,text,text,boolean,jsonb,text,timestamptz,integer,text,uuid[],timestamptz,timestamptz,integer,text,text)',
    'public.biz_ticket_checkout_finalize(uuid,text,text,text,text,text,text,boolean)',
    'public.issue_1930_claim_ticket_provider_attempt(uuid,uuid,text,text,text)',
    'public.issue_1930_commit_ticket_provider_attempt(uuid,bigint,text,text,text,text)',
    'public.issue_1930_ticket_checkout_preflight(uuid,text)'
  ] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN
      v_fail := v_fail || format(E'\n  %s: function is missing', v_fn);
      CONTINUE;
    END IF;
    v_def := lower(pg_get_functiondef(to_regprocedure(v_fn)));

    -- No FOR UPDATE on events or brands, in either spelling.
    IF v_def ~ 'from\s+public\.(events|brands)\M[^;]*\mfor\s+update\M' THEN
      v_fail := v_fail || format(E'\n  %s: locks events or brands FOR UPDATE', v_fn);
    END IF;
    IF v_def ~ 'for\s+update\s+of\s+e\M' THEN
      v_fail := v_fail || format(E'\n  %s: locks the event FOR UPDATE OF e', v_fn);
    END IF;
    -- Never writes the brand row.
    IF v_def ~ 'update\s+public\.brands' THEN
      v_fail := v_fail || format(E'\n  %s: UPDATEs public.brands', v_fn);
    END IF;

    -- The event lock is FOR NO KEY UPDATE and the brand lock is FOR SHARE.
    v_event_pos := position(substring(v_def from 'public\.events\M[^;]*\mfor\s+no\s+key\s+update\M') in v_def);
    v_brand_pos := position(substring(v_def from 'from\s+public\.brands\M[^;]*\mfor\s+share\M') in v_def);
    IF v_event_pos = 0 OR substring(v_def from 'public\.events\M[^;]*\mfor\s+no\s+key\s+update\M') IS NULL THEN
      v_fail := v_fail || format(E'\n  %s: no events FOR NO KEY UPDATE lock', v_fn);
    END IF;
    IF v_brand_pos = 0 OR substring(v_def from 'from\s+public\.brands\M[^;]*\mfor\s+share\M') IS NULL THEN
      v_fail := v_fail || format(E'\n  %s: no brands FOR SHARE lock', v_fn);
    END IF;
    -- Order unchanged from #2101 A3.1: event before brand.
    IF v_event_pos > 0 AND v_brand_pos > 0 AND v_brand_pos < v_event_pos THEN
      v_fail := v_fail || format(E'\n  %s: locks the brand before the event', v_fn);
    END IF;
  END LOOP;

  IF v_fail <> '' THEN
    RAISE EXCEPTION 'issue_4943_checkout_lock_modes FAILED:%', v_fail;
  END IF;
  RAISE NOTICE 'issue_4943_checkout_lock_modes PASS: six checkout functions lock events FOR NO KEY UPDATE then brands FOR SHARE';
END;
$guard$;

\echo 'issue_4943_checkout_lock_modes.catalog.pg17: PASS'
