-- issue #3281 — add-ons on every offering: switch on.
--
-- Turns on all four public.add_on_rollout switches (one row, id = true):
--   multi_link_enabled   an add-on can come with several tickets;
--   free_parent_enabled  a free ticket can carry a paid add-on;
--   plan_enabled         add-ons ride on payment-plan packages;
--   rsvp_enabled         an RSVP can offer free add-ons.
--
-- Applied by Seth with the guarded exact-file helper, AFTER
-- 20281228003281_issue_3281_drop_ticket_link.sql (S8). The drift guard pins
-- the S8 body of issue_3281_assert_kept_extras_fit_tier, so this file refuses
-- to run before S8.
--
-- Kill switch: never edit or revert this file. Ship a later migration that,
-- with the same drift and state guards, sets the chosen switch or switches
-- false (UPDATE ... WHERE id). Effects:
--   multi_link off   carts dedupe by add-on again; biz_offering_add_ons_save
--                    refuses any add-on still linked more than once
--                    (add_on_multi_link_off) until the host trims it;
--   free_parent off  quote and session refuse paid add-ons on free parents;
--   plan off         paying a plan package in full loses its add-on again
--                    (pass-7 H-8 returns under this partial switch);
--   rsvp off         the RSVP picker disappears and submits with add-ons
--                    are refused.
-- Existing orders and holds keep their rows. The web flag
-- EXPO_PUBLIC_FF_EXTRAS_ENABLED=false hides the client side, but needs a new
-- commit carrying [deploy] (a Vercel redeploy re-reads the same commit).
--
-- Static SQL only. Raises no 40001; no conflict is possible here, so no PT409.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3281_add_on_switch(text)','53b5fa360555591aceabec7658a6eade'),
    ('public.issue_3281_add_on_rollout_flags()','f9b47846dd7df0aaec1a9481a246e67d'),
    ('public.issue_3281_assert_kept_extras_fit_tier(uuid,boolean,text[])','7b1dec6fb7e57990ab4f50d543fb6c52')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 switch-on drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- Refuses a second run, and never runs over a row someone already changed.
DO $state$
BEGIN
  IF (SELECT count(*) FROM public.add_on_rollout) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM public.add_on_rollout r
        WHERE r.id AND NOT r.multi_link_enabled AND NOT r.free_parent_enabled
          AND NOT r.plan_enabled AND NOT r.rsvp_enabled) THEN
    RAISE EXCEPTION 'issue #3281 switch-on: expected one add_on_rollout row with every switch off';
  END IF;
END;
$state$;

DO $flip$
DECLARE n integer;
BEGIN
  UPDATE public.add_on_rollout SET
    multi_link_enabled = true, free_parent_enabled = true, plan_enabled = true, rsvp_enabled = true,
    updated_at = now(),
    updated_by = 'migration 20281228013281 (#3281 switch-on, Seth approved 2026-12-02)'
  WHERE id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION 'issue #3281 switch-on: expected to update 1 add_on_rollout row, updated %', n;
  END IF;
END;
$flip$;

DO $post$
BEGIN
  IF NOT (public.issue_3281_add_on_switch('multi_link_enabled')
          AND public.issue_3281_add_on_switch('free_parent_enabled')
          AND public.issue_3281_add_on_switch('plan_enabled')
          AND public.issue_3281_add_on_switch('rsvp_enabled')) THEN
    RAISE EXCEPTION 'issue #3281 switch-on: a switch still reads off';
  END IF;
  IF public.issue_3281_add_on_rollout_flags() IS DISTINCT FROM
     '{"addOnsEnabled":true,"addOnsOnPlanEnabled":true,"freeParentEnabled":true,"rsvpEnabled":true}'::jsonb THEN
    RAISE EXCEPTION 'issue #3281 switch-on: rollout flags read %', public.issue_3281_add_on_rollout_flags();
  END IF;
END;
$post$;

COMMENT ON TABLE public.add_on_rollout IS
  'issue #3281: add-on rollout switches; all four on since 20281228013281. Kill switch: a later migration sets a switch false (WHERE id). Written only by service_role in an approved step.';

COMMIT;
