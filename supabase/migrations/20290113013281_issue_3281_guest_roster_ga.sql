-- #3281 (item 7 follow-through): the server guest roster is on for every
-- brand. Seth, 10 Dec 2026: "do not do a gradual roll out. turn everything on."
--
-- Before: a brand with no guest_roster_brand_rollouts row read as 'dark', so
-- only the one internal_read fixture brand ever saw the #873 roster (and the
-- #3281 booked-start sort and search built on it). Every other host got the
-- legacy guests screen, and Ari's list_guest_roster failed with
-- guest_roster_disabled on every real brand.
--
-- After: a brand with no row reads as 'ga' (read, single actions, bulk actions
-- and export, each still behind its global feature flag). An explicit row
-- still wins, so a brand can be held back deliberately with phase 'dark'.
-- Same shape as #3872's general availability (missing state defaults to GA,
-- an explicit dark row wins).
--
-- The four global switches (guest_roster_read_enabled,
-- guest_roster_single_actions_enabled, guest_roster_bulk_actions_enabled,
-- guest_roster_export_enabled) are not changed here: #4130 makes
-- admin_set_feature_flag the audited authority, so they are turned on in
-- Mingla Admin > Feature flags after this applies.
--
-- APPLY LAST (tester P1-1 on #3281): guest_roster_read_enabled is already on
-- in production, so this migration is the switch-on itself. Apply it only
-- after 20290113003281 is applied, the PR is merged (web deployed) and the
-- approved Host OTA that carries the new roster screen is live. Renamed from
-- 20290111033281, then 20290112003281 (never applied anywhere), so the file
-- order is the apply order and both sort after production's 20290112014844.
--
-- The rule (a nondeleted brand with no guest_roster_brand_rollouts row
-- resolves to phase 'ga'; an explicit row, including 'dark', wins) is part of
-- the invariant I-ROSTER-GA-AND-PARITY, declared in the roster parity pg17
-- suite (GA-1).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Drift guard: the body replaced below must be exactly the #873 body that is
-- live (md5 of pg_get_functiondef read from production on 10 Dec 2026).
DO $drift$
BEGIN
  IF md5(pg_get_functiondef('public.biz_guest_roster_rollout(uuid)'::regprocedure))
     <> 'bf3b3c6d46979510e2135a30163c255b' THEN
    RAISE EXCEPTION 'issue_3281_roster_ga_rollout_body_drift';
  END IF;
END;
$drift$;

CREATE OR REPLACE FUNCTION public.biz_guest_roster_rollout(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_phase text;
  v_found boolean := false;
  v_read boolean := false;
  v_single boolean := false;
  v_bulk boolean := false;
  v_export boolean := false;
BEGIN
  SELECT r.phase, true INTO v_phase, v_found
  FROM public.guest_roster_brand_rollouts r WHERE r.brand_id=p_brand_id;
  IF NOT COALESCE(v_found,false) THEN
    -- #3281: no row means general availability for a live brand.
    v_phase := CASE WHEN EXISTS (
      SELECT 1 FROM public.brands b WHERE b.id=p_brand_id AND b.deleted_at IS NULL
    ) THEN 'ga' ELSE 'dark' END;
  END IF;
  v_phase := COALESCE(v_phase,'dark');
  SELECT COALESCE(bool_or(f.flag_key='guest_roster_read_enabled' AND f.is_enabled),false),
         COALESCE(bool_or(f.flag_key='guest_roster_single_actions_enabled' AND f.is_enabled),false),
         COALESCE(bool_or(f.flag_key='guest_roster_bulk_actions_enabled' AND f.is_enabled),false),
         COALESCE(bool_or(f.flag_key='guest_roster_export_enabled' AND f.is_enabled),false)
  INTO v_read,v_single,v_bulk,v_export
  FROM public.feature_flags f
  WHERE f.flag_key IN ('guest_roster_read_enabled','guest_roster_single_actions_enabled',
                       'guest_roster_bulk_actions_enabled','guest_roster_export_enabled');
  RETURN jsonb_build_object(
    'phase',v_phase,
    'readEnabled',v_read AND public.biz_guest_roster_phase_rank(v_phase)>=1,
    'singleActionsEnabled',v_single AND public.biz_guest_roster_phase_rank(v_phase)>=3,
    'bulkActionsEnabled',v_single AND v_bulk AND public.biz_guest_roster_phase_rank(v_phase)>=4,
    'exportEnabled',v_export AND public.biz_guest_roster_phase_rank(v_phase)>=4
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.biz_guest_roster_rollout(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.biz_guest_roster_rollout(uuid) TO service_role;

-- Postcondition: a brand with no row is 'ga', and a deleted or unknown brand is 'dark'.
DO $post$
DECLARE v_brand uuid;
BEGIN
  SELECT b.id INTO v_brand FROM public.brands b
  WHERE b.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.guest_roster_brand_rollouts r WHERE r.brand_id=b.id)
  LIMIT 1;
  IF v_brand IS NOT NULL AND public.biz_guest_roster_rollout(v_brand)->>'phase' <> 'ga' THEN
    RAISE EXCEPTION 'issue_3281_roster_ga_default_not_ga';
  END IF;
  IF public.biz_guest_roster_rollout('00000000-0000-4000-8000-000000003281')->>'phase' <> 'dark' THEN
    RAISE EXCEPTION 'issue_3281_roster_ga_unknown_brand_not_dark';
  END IF;
END;
$post$;

COMMIT;
