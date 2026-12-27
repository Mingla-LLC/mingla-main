-- issue #4931: a tapped push is recorded through a function.
--
-- Both apps wrote push_clicked straight to notifications. The table's update policy keeps a person
-- to their own rows but not to one column, and apps change that table only through functions
-- (I-4931-APPS-NEVER-WRITE-THE-TABLE). push_health_v1 and the Push page read what this records.
-- App versions already on phones keep writing the table; nothing here stops them.
--
-- Undo: put the apps' direct write back, then DROP FUNCTION public.inbox_push_tapped_v1(uuid).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Own row only, any app's kind, also after the row was removed from the list. The first tap counts.
CREATE FUNCTION public.inbox_push_tapped_v1(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'not_signed_in' USING ERRCODE = '42501'; END IF;
  UPDATE public.notifications SET push_clicked = true, push_clicked_at = now()
   WHERE id = p_id AND user_id = v_me AND push_clicked IS NOT TRUE;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.inbox_push_tapped_v1(uuid) IS '#4931: records that the signed-in person tapped the push of one of their own notifications.';
REVOKE ALL ON FUNCTION public.inbox_push_tapped_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbox_push_tapped_v1(uuid) TO authenticated;
COMMIT;
