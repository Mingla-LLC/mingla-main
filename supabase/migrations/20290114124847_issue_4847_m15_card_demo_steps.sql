-- #4847 M15 (P5, the P4 leftovers): the host card's Demo steps section (S16.2).
--
--   crm_record_demo_steps(record): the card's demo steps (crm_alerts of kind demo_step,
--   made by M6 when a booking is linked): each step's title, when it is due, and whether it
--   is ticked (by the host's Confirm link, by the server, or by a person, with who and why).
--   A person ticks one with crm_alert_clear (M10). Read only; the Hosts and creators area.
--
-- Rollback: DROP FUNCTION public.crm_record_demo_steps(uuid).

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.crm_record_demo_steps(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'due_by', a.due_by, 'meta', a.meta,
                                        'done', a.cleared_at IS NOT NULL, 'done_at', a.cleared_at,
                                        'done_by', a.cleared_by, 'reason', a.clear_reason)
                     ORDER BY a.due_by NULLS LAST, a.created_at)
      FROM public.crm_alerts a
     WHERE a.record_id = p_record AND a.kind = 'demo_step'), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_demo_steps(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_demo_steps(uuid) TO authenticated, service_role;

COMMIT;
