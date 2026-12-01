-- ===========================================================================
-- #4571 Automatic cards: Admin can save one route again
--
-- Server only; no UI change. Admin > Settings > Automatic cards sends the
-- whole routes object on every change, and ops_setting_set checked EVERY
-- route against the board (card exists, not removed, at most one level
-- down). With any stored route pointing at a removed card, every save was
-- refused, whichever route was changed.
--
-- Now the card check runs only on a route whose value is new or different
-- from the stored one, and on the fallback only when it differs from the
-- stored fallback. Untouched routes pass as they are. Unchanged:
--   - who may save the routes (owner or admin, signed in, never an agent);
--   - the format checks (object shape, allowed keys, key pattern, uuid,
--     fallback type, at most 60 routes);
--   - every other setting key, the stored shape, the log entry, and the
--     function's signature, SECURITY DEFINER, search_path, owner and grants
--     (CREATE OR REPLACE keeps them).
--
-- Body copied from 20280626004398_issue_4398_routes_and_people.sql (the
-- production definition); only the auto_card_routes card check and one
-- DECLARE line differ.
-- ===========================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.ops_setting_set(p_key text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v record; v_value jsonb := p_value; v_email text; v_before jsonb; -- #4398
  v_stored jsonb; -- #4571: the routes as they are stored now
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_key = 'auto_card_routes' THEN
    -- #4398 (A1): the routes are the owner's or an admin's to change, signed
    -- in (never an agent), and audited like every switch.
    IF v.via IS NOT NULL OR public.admin_team_role() IS DISTINCT FROM 'owner' AND public.admin_team_role() IS DISTINCT FROM 'admin' THEN
      RAISE EXCEPTION 'forbidden: Only the owner or an admin can change where automatic cards go.' USING ERRCODE = '42501';
    END IF;
  ELSE
    PERFORM public.ops_owner_person_only('Only the owner can change these switches.');
  END IF;
  IF p_key = 'auto_card_routes' THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'object' OR jsonb_typeof(p_value->'routes') IS DISTINCT FROM 'object'
       OR (p_value ? 'fallback' AND jsonb_typeof(p_value->'fallback') NOT IN ('string', 'null'))
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_value) k WHERE k NOT IN ('routes', 'fallback'))
       OR (SELECT count(*) FROM jsonb_object_keys(p_value->'routes')) > 60 THEN
      RAISE EXCEPTION 'invalid_setting: Send routes as {"routes": {"<kind>": "<card id>"}, "fallback": "<card id>"}.' USING ERRCODE = '22023';
    END IF;
    -- #4571: the card check runs only on a route that is new or changed
    -- against the stored value, and on the fallback only when it changes, so
    -- one route can be saved while another still points at a removed card
    -- (Settings shows those as "Nowhere to go"). The format checks still run
    -- on every route.
    v_stored := COALESCE(public.ops_setting('auto_card_routes'), '{}'::jsonb);
    IF jsonb_typeof(v_stored) IS DISTINCT FROM 'object' THEN v_stored := '{}'::jsonb; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_each(p_value->'routes') e
                WHERE e.key !~ '^[a-z_]{2,40}$' OR jsonb_typeof(e.value) <> 'string' OR NOT public.ops_is_uuid(e.value #>> '{}')
                   OR (e.value IS DISTINCT FROM (v_stored->'routes'->e.key)
                       AND NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = (e.value #>> '{}')::uuid AND w.archived_at IS NULL AND w.depth <= 1)))
       OR (jsonb_typeof(p_value->'fallback') = 'string' AND (NOT public.ops_is_uuid(p_value->>'fallback')
           OR ((p_value->'fallback') IS DISTINCT FROM (v_stored->'fallback')
               AND NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = (p_value->>'fallback')::uuid AND w.archived_at IS NULL AND w.depth <= 1)))) THEN
      RAISE EXCEPTION 'invalid_setting: A route goes to a card on the board that is not removed and is at most one level down (its cards would be too deep otherwise).' USING ERRCODE = '22023';
    END IF;
    v_value := jsonb_build_object('routes', p_value->'routes', 'fallback', COALESCE(p_value->'fallback', 'null'::jsonb));
  ELSIF p_key IN ('auto_steps', 'brand_auto_cards') THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'invalid_setting: Switch it on or off.' USING ERRCODE = '22023';
    END IF;
  ELSIF p_key = 'marketing_owner' THEN
    IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN
      v_value := 'null'::jsonb;
    ELSE
      v_email := CASE WHEN jsonb_typeof(p_value) = 'string' THEN lower(btrim(p_value #>> '{}')) END;
      IF v_email IS NULL OR NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_email AND d.status = 'active') THEN
        RAISE EXCEPTION 'invalid_setting: The marketing owner must be an active teammate, or nobody.' USING ERRCODE = '22023';
      END IF;
      v_value := to_jsonb(v_email);
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid_setting: That switch does not exist.' USING ERRCODE = '22023';
  END IF;
  v_before := public.ops_setting(p_key);
  UPDATE public.ops_settings SET value = v_value, updated_by = v.actor_email, updated_at = now() WHERE key = p_key;
  IF p_key = 'brand_auto_cards' AND v_value = 'true'::jsonb AND public.ops_setting('brand_auto_since') = 'null'::jsonb THEN
    UPDATE public.ops_settings SET value = to_jsonb(now()), updated_by = v.actor_email, updated_at = now() WHERE key = 'brand_auto_since';
  END IF;
  IF p_key = 'auto_steps' AND v_value = 'true'::jsonb AND public.ops_setting('follow_through_since') = 'null'::jsonb THEN
    UPDATE public.ops_settings SET value = to_jsonb(now()), updated_by = v.actor_email, updated_at = now() WHERE key = 'follow_through_since';
  END IF;
  PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    CASE WHEN p_key = 'auto_card_routes' THEN format('%s changed where automatic cards go.', public.ops_name(v.actor_email))
         ELSE format('%s set %s to %s.', public.ops_name(v.actor_email), replace(p_key, '_', ' '), COALESCE(v_value #>> '{}', 'nobody')) END,
    jsonb_build_object('key', p_key) || CASE WHEN p_key = 'auto_card_routes' THEN jsonb_build_object('before', v_before, 'after', v_value) ELSE '{}'::jsonb END);
  RETURN jsonb_build_object('settings', public.ops_settings_get());
END;
$function$;

COMMIT;

-- ROLLBACK (restores the previous body, from 20280626004398):
-- BEGIN;
-- SET LOCAL lock_timeout = '3s';
-- CREATE OR REPLACE FUNCTION public.ops_setting_set(p_key text, p_value jsonb)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'pg_catalog', 'pg_temp'
-- AS $function$
-- DECLARE v record; v_value jsonb := p_value; v_email text; v_before jsonb; -- #4398
-- BEGIN
--   SELECT * INTO v FROM public.crm_ctx();
--   IF p_key = 'auto_card_routes' THEN
--     -- #4398 (A1): the routes are the owner's or an admin's to change, signed
--     -- in (never an agent), and audited like every switch.
--     IF v.via IS NOT NULL OR public.admin_team_role() IS DISTINCT FROM 'owner' AND public.admin_team_role() IS DISTINCT FROM 'admin' THEN
--       RAISE EXCEPTION 'forbidden: Only the owner or an admin can change where automatic cards go.' USING ERRCODE = '42501';
--     END IF;
--   ELSE
--     PERFORM public.ops_owner_person_only('Only the owner can change these switches.');
--   END IF;
--   IF p_key = 'auto_card_routes' THEN
--     IF jsonb_typeof(p_value) IS DISTINCT FROM 'object' OR jsonb_typeof(p_value->'routes') IS DISTINCT FROM 'object'
--        OR (p_value ? 'fallback' AND jsonb_typeof(p_value->'fallback') NOT IN ('string', 'null'))
--        OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_value) k WHERE k NOT IN ('routes', 'fallback'))
--        OR (SELECT count(*) FROM jsonb_object_keys(p_value->'routes')) > 60 THEN
--       RAISE EXCEPTION 'invalid_setting: Send routes as {"routes": {"<kind>": "<card id>"}, "fallback": "<card id>"}.' USING ERRCODE = '22023';
--     END IF;
--     IF EXISTS (SELECT 1 FROM jsonb_each(p_value->'routes') e
--                 WHERE e.key !~ '^[a-z_]{2,40}$' OR jsonb_typeof(e.value) <> 'string' OR NOT public.ops_is_uuid(e.value #>> '{}')
--                    OR NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = (e.value #>> '{}')::uuid AND w.archived_at IS NULL AND w.depth <= 1))
--        OR (jsonb_typeof(p_value->'fallback') = 'string' AND (NOT public.ops_is_uuid(p_value->>'fallback')
--            OR NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = (p_value->>'fallback')::uuid AND w.archived_at IS NULL AND w.depth <= 1))) THEN
--       RAISE EXCEPTION 'invalid_setting: A route goes to a card on the board that is not removed and is at most one level down (its cards would be too deep otherwise).' USING ERRCODE = '22023';
--     END IF;
--     v_value := jsonb_build_object('routes', p_value->'routes', 'fallback', COALESCE(p_value->'fallback', 'null'::jsonb));
--   ELSIF p_key IN ('auto_steps', 'brand_auto_cards') THEN
--     IF jsonb_typeof(p_value) IS DISTINCT FROM 'boolean' THEN
--       RAISE EXCEPTION 'invalid_setting: Switch it on or off.' USING ERRCODE = '22023';
--     END IF;
--   ELSIF p_key = 'marketing_owner' THEN
--     IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN
--       v_value := 'null'::jsonb;
--     ELSE
--       v_email := CASE WHEN jsonb_typeof(p_value) = 'string' THEN lower(btrim(p_value #>> '{}')) END;
--       IF v_email IS NULL OR NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_email AND d.status = 'active') THEN
--         RAISE EXCEPTION 'invalid_setting: The marketing owner must be an active teammate, or nobody.' USING ERRCODE = '22023';
--       END IF;
--       v_value := to_jsonb(v_email);
--     END IF;
--   ELSE
--     RAISE EXCEPTION 'invalid_setting: That switch does not exist.' USING ERRCODE = '22023';
--   END IF;
--   v_before := public.ops_setting(p_key);
--   UPDATE public.ops_settings SET value = v_value, updated_by = v.actor_email, updated_at = now() WHERE key = p_key;
--   IF p_key = 'brand_auto_cards' AND v_value = 'true'::jsonb AND public.ops_setting('brand_auto_since') = 'null'::jsonb THEN
--     UPDATE public.ops_settings SET value = to_jsonb(now()), updated_by = v.actor_email, updated_at = now() WHERE key = 'brand_auto_since';
--   END IF;
--   IF p_key = 'auto_steps' AND v_value = 'true'::jsonb AND public.ops_setting('follow_through_since') = 'null'::jsonb THEN
--     UPDATE public.ops_settings SET value = to_jsonb(now()), updated_by = v.actor_email, updated_at = now() WHERE key = 'follow_through_since';
--   END IF;
--   PERFORM public.ops_log_write(v.actor_email, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
--     CASE WHEN p_key = 'auto_card_routes' THEN format('%s changed where automatic cards go.', public.ops_name(v.actor_email))
--          ELSE format('%s set %s to %s.', public.ops_name(v.actor_email), replace(p_key, '_', ' '), COALESCE(v_value #>> '{}', 'nobody')) END,
--     jsonb_build_object('key', p_key) || CASE WHEN p_key = 'auto_card_routes' THEN jsonb_build_object('before', v_before, 'after', v_value) ELSE '{}'::jsonb END);
--   RETURN jsonb_build_object('settings', public.ops_settings_get());
-- END;
-- $function$;
-- COMMIT;
