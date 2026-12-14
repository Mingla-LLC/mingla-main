-- #4847 M24 (P8): two internal helpers were left executable by PUBLIC (and so anon and signed-in callers).
--
-- Found in P8 by the #3802 tester catalog check (XA-1): crm_4847_rotation_country(text) (M5) and
-- crm_4847_upload_items() (M16) were created without REVOKE, so the default PUBLIC EXECUTE stayed. Both are
-- read-only (a country code check and the fixed list of upload items) and are only called from inside
-- SECURITY DEFINER functions, but every crm_ helper is service-role only (INVARIANT: no internal crm_ function
-- is executable by anon). This restores that.
--
-- Rollback: GRANT EXECUTE ON FUNCTION … TO PUBLIC (not recommended).
BEGIN;
REVOKE ALL ON FUNCTION public.crm_4847_rotation_country(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_rotation_country(text) TO service_role;
REVOKE ALL ON FUNCTION public.crm_4847_upload_items() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_upload_items() TO service_role;
COMMIT;
