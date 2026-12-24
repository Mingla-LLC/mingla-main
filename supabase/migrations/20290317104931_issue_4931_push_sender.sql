-- #4931: Mingla sends its own push notifications (switched off).
--
-- Today every push goes through one outside provider. This adds the database half of our own sender:
--   push_apps         one row per app: who sends for it and to what share of people (0 = off)
--   push_test_people  accounts that use our sender while the share is still 0
--   push_devices      one row per phone per app, owned by the person signed in on it now
--   push_lookups      when we last asked the old provider for a person's phones
--   push_messages     one row per push per person, written once per dedupe key
--   push_jobs         one row per message per phone, with every provider answer
--   push_moments      one switch per new moment, all off; push_moment_testers = who sees them early
--   push_sender_state worker kick time, provider holds and the last alert sent
--
-- RULES
--   * One sender per person per app. push_route_v1 is the only place that decides it. A person is on
--     our sender when they are a test person or their stable bucket is under push_apps.percent.
--   * A push is queued in one transaction with its jobs. The worker is kicked by pg_net after commit
--     and a one-minute sweep picks up anything a lost kick left behind.
--   * A phone belongs to the last person who signed in on it. Registering moves the row; signing
--     out deletes it. A job never goes to a phone whose owner changed after it was queued.
--   * "Phone gone" from Apple or Google removes that phone only if it has not registered again
--     since the job was claimed. A refused key never removes phones: it holds the jobs.
--   * Each job says whether it is an event update or a promo (purpose).
--
-- The rules it keeps are declared in the pg17 suite issue_4931_push_sender.implementor.
-- Rollback: UPDATE push_apps SET percent = 0; DELETE FROM push_test_people; (back to the old
-- provider at once). Down path: unschedule issue_4931_push_sweep, delete its ops_cron_registry row,
-- drop the push_* functions, then the tables above in reverse order.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE EXCEPTION '#4931: the cron registry (20290309204943) must be applied first';
  END IF;
END
$precheck$;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
CREATE TABLE public.push_apps (
  app text PRIMARY KEY CHECK (app ~ '^[a-z][a-z0-9_]{1,31}$'),
  apns_topic text NOT NULL,
  percent integer NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
  -- While true, people's phones are still read from the old provider (apps already installed
  -- register only there). Set false once every supported version registers here.
  provider_lookup boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.push_apps (app, apns_topic) VALUES
  ('consumer', 'com.mingla.app.v2'),
  ('business', 'com.sethogieva.minglabusiness');

CREATE TABLE public.push_test_people (
  app text NOT NULL REFERENCES public.push_apps(app) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, user_id)
);

CREATE TABLE public.push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL REFERENCES public.push_apps(app) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  token text NOT NULL CHECK (char_length(token) BETWEEN 32 AND 4096 AND token !~ '\s'),
  permission text NOT NULL DEFAULT 'granted'
    CHECK (permission IN ('granted', 'denied', 'not_determined')),
  app_build text CHECK (app_build IS NULL OR char_length(app_build) <= 64),
  -- 'app' = the phone told us itself; 'lookup' = read from the old provider.
  source text NOT NULL CHECK (source IN ('app', 'lookup')),
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The sign-in that reported this phone. When it ends anywhere, the phone hears nothing more.
  session_id uuid,
  gone_at timestamptz,
  gone_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_devices_phone_key UNIQUE (app, platform, token)
);
CREATE INDEX push_devices_owner_idx ON public.push_devices (user_id, app) WHERE gone_at IS NULL;

CREATE TABLE public.push_lookups (
  app text NOT NULL REFERENCES public.push_apps(app) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (app, user_id)
);

CREATE TABLE public.push_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL REFERENCES public.push_apps(app) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  notification_id uuid,
  kind text NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 120),
  purpose text NOT NULL CHECK (purpose IN ('update', 'promo')),
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 300),
  -- Everything the worker needs to build the Apple and Google bodies.
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND pg_column_size(content) <= 16000),
  urgent boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'lookup'
    CHECK (state IN ('lookup', 'ready', 'no_phone', 'expired')),
  lookup_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_messages_dedupe_key UNIQUE (app, user_id, dedupe_key)
);
CREATE INDEX push_messages_lookup_idx ON public.push_messages (next_attempt_at) WHERE state = 'lookup';
CREATE INDEX push_messages_created_idx ON public.push_messages (created_at);
-- One sound per chat every 5 minutes: has this chat already made one?
CREATE INDEX push_messages_chat_sound_idx ON public.push_messages (user_id, (content->>'collapse'), created_at)
  WHERE content->>'collapse' IS NOT NULL;

CREATE TABLE public.push_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.push_messages(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.push_devices(id) ON DELETE SET NULL,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  state text NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting', 'accepted', 'gone', 'refused', 'expired', 'moved')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  http_status integer,
  reason text CHECK (reason IS NULL OR char_length(reason) <= 120),
  provider_id text CHECK (provider_id IS NULL OR char_length(provider_id) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT push_jobs_once_per_phone UNIQUE (message_id, device_id)
);
CREATE INDEX push_jobs_due_idx ON public.push_jobs (next_attempt_at) WHERE state = 'waiting';
CREATE INDEX push_jobs_finished_idx ON public.push_jobs (finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX push_jobs_device_idx ON public.push_jobs (device_id) WHERE device_id IS NOT NULL;

CREATE TABLE public.push_sender_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  kicked_at timestamptz,
  ios_held_until timestamptz,
  android_held_until timestamptz,
  key_refused_at timestamptz,
  alert_fingerprint text,
  alert_at timestamptz,
  alert_kicked_at timestamptz
);
INSERT INTO public.push_sender_state (id) VALUES (true);

CREATE TABLE public.push_register_rate (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL,
  calls integer NOT NULL
);

DO $lock$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_apps','push_test_people','push_devices','push_lookups',
    'push_messages','push_jobs','push_sender_state','push_register_rate'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
  -- The server reads these for support and reporting. Every write goes through a function.
  FOREACH t IN ARRAY ARRAY['push_apps','push_test_people','push_messages','push_jobs','push_sender_state'] LOOP
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$lock$;

COMMENT ON TABLE public.push_devices IS
  '#4931 One row per phone per app, owned by the person signed in on it now. Holds the push address, so no role reads it directly; only the push_* functions do.';
COMMENT ON TABLE public.push_apps IS
  '#4931 The sender switch. percent = share of people whose pushes go through our own sender; 0 = off.';

-- ── 2. Who sends ────────────────────────────────────────────────────────────
CREATE FUNCTION public.push_route_v1(p_app text, p_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.push_apps a
    WHERE a.app = p_app
      AND (pg_catalog.mod(pg_catalog.abs(pg_catalog.hashtext(p_user_id::text)::bigint), 100) < a.percent
           OR EXISTS (SELECT 1 FROM public.push_test_people t
                      WHERE t.app = a.app AND t.user_id = p_user_id))
  ) THEN 'mingla' ELSE 'provider' END;
$function$;

-- ── 3. Phones ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.register_push_device(
  p_app text, p_platform text, p_token text, p_permission text, p_app_build text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_session text := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id';
  v_calls integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'PT401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_apps WHERE app = p_app)
     OR COALESCE(p_platform NOT IN ('ios', 'android'), true)
     OR COALESCE(p_permission NOT IN ('granted', 'denied', 'not_determined'), true)
     OR p_token IS NULL OR p_token ~ '\s' OR char_length(p_token) NOT BETWEEN 32 AND 4096
     OR (p_platform = 'ios' AND (p_token !~ '^[0-9A-Fa-f]+$' OR char_length(p_token) > 400)) THEN
    RAISE EXCEPTION 'invalid_push_device' USING ERRCODE = 'PT400';
  END IF;

  INSERT INTO public.push_register_rate AS r (user_id, window_started_at, calls)
  VALUES (v_uid, now(), 1)
  ON CONFLICT (user_id) DO UPDATE SET
    calls = CASE WHEN r.window_started_at < now() - interval '10 minutes' THEN 1 ELSE r.calls + 1 END,
    window_started_at = CASE WHEN r.window_started_at < now() - interval '10 minutes'
                             THEN now() ELSE r.window_started_at END
  RETURNING calls INTO v_calls;
  IF v_calls > 60 THEN
    RAISE EXCEPTION 'too_many_requests' USING ERRCODE = 'PT429';
  END IF;

  INSERT INTO public.push_devices AS d (app, user_id, platform, token, permission, app_build, source, session_id)
  VALUES (p_app, v_uid, p_platform,
          CASE WHEN p_platform = 'ios' THEN lower(p_token) ELSE p_token END,
          p_permission, left(p_app_build, 64), 'app',
          CASE WHEN v_session ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN v_session::uuid END)
  ON CONFLICT ON CONSTRAINT push_devices_phone_key DO UPDATE SET
    user_id = EXCLUDED.user_id, permission = EXCLUDED.permission, app_build = EXCLUDED.app_build,
    session_id = EXCLUDED.session_id, source = 'app', registered_at = clock_timestamp(), gone_at = NULL, gone_reason = NULL;

  -- 25 phones per person per app; the oldest go first.
  DELETE FROM public.push_devices d USING (
    SELECT id FROM public.push_devices
    WHERE user_id = v_uid AND app = p_app
    ORDER BY registered_at DESC OFFSET 25
  ) old WHERE d.id = old.id;
END;
$function$;

-- Works signed out too: a phone that signed out with no signal says so when it is next opened. The
-- caller must know both the phone's own address and whose phone it was, and can only remove it.
CREATE FUNCTION public.unregister_push_device(p_app text, p_platform text, p_token text, p_user_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  DELETE FROM public.push_devices
  WHERE app = p_app AND platform = p_platform AND user_id = p_user_id
    AND token = CASE WHEN p_platform = 'ios' THEN lower(p_token) ELSE p_token END;
$function$;

-- Is the sign-in that reported a phone still open? Unknown counts as open.
CREATE FUNCTION public.push_session_open_v1(p_session_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_open boolean;
BEGIN
  IF p_session_id IS NULL OR to_regclass('auth.sessions') IS NULL THEN RETURN true; END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = $1)' INTO v_open USING p_session_id;
  RETURN v_open;
END;
$function$;

-- ── 4. Pictures ─────────────────────────────────────────────────────────────
-- p_picture: {"of":"event"|"person"|"brand","id":"<uuid>"} from the notification table in code.
CREATE FUNCTION public.push_picture_v1(p_picture jsonb)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_id uuid; v_url text;
BEGIN
  IF COALESCE(p_picture->>'id', '') !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN RETURN NULL; END IF;
  v_id := (p_picture->>'id')::uuid;
  CASE p_picture->>'of'
    WHEN 'event' THEN
      -- A video cover shows its still, never the video file.
      SELECT COALESCE(NULLIF(e.cover_media_poster_url, ''),
                      CASE WHEN COALESCE(e.cover_media_type, 'image') NOT LIKE 'video%' THEN NULLIF(e.cover_media_url, '') END)
        INTO v_url FROM public.events e WHERE e.id = v_id;
    WHEN 'person' THEN
      SELECT NULLIF(p.avatar_url, '') INTO v_url FROM public.profiles p WHERE p.id = v_id;
    WHEN 'brand' THEN
      SELECT NULLIF(b.profile_photo_url, '') INTO v_url FROM public.brands b
      WHERE b.id = v_id AND COALESCE(b.profile_photo_type, 'image') NOT LIKE 'video%';
    ELSE RETURN NULL;
  END CASE;
  RETURN CASE WHEN v_url ~ '^https://\S+$' AND char_length(v_url) <= 1000 THEN v_url END;
END;
$function$;

-- ── 5. Kick the worker ──────────────────────────────────────────────────────
-- At most one kick every 2 seconds. A worker looks for new work once more 3 seconds after it runs
-- dry, so a push queued inside that gap is still sent straight away.
CREATE FUNCTION public.push_kick_v1(p_action text DEFAULT 'run')
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_url text; v_key text;
BEGIN
  IF p_action NOT IN ('run', 'health') THEN RAISE EXCEPTION 'invalid_push_action'; END IF;
  IF p_action = 'run' THEN
    PERFORM 1 FROM public.push_sender_state
    WHERE id AND (kicked_at IS NULL OR kicked_at < clock_timestamp() - interval '2 seconds')
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
  IF v_url IS NULL OR v_key IS NULL THEN
    RAISE WARNING 'push: Vault supabase_url or service_role_key is missing, worker not kicked';
    RETURN false;
  END IF;
  PERFORM net.http_post(
    url := v_url || '/functions/v1/push-sender',
    body := pg_catalog.jsonb_build_object('action', p_action),
    headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := 5000);
  IF p_action = 'run' THEN UPDATE public.push_sender_state SET kicked_at = clock_timestamp() WHERE id; END IF;
  RETURN true;
END;
$function$;

-- ── 6. Queue one push for one person ────────────────────────────────────────
CREATE FUNCTION public.push_make_jobs_v1(p_message_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.push_jobs (message_id, device_id, platform)
  SELECT m.id, d.id, d.platform
  FROM public.push_messages m
  JOIN public.push_devices d ON d.user_id = m.user_id AND d.app = m.app
  WHERE m.id = p_message_id AND d.gone_at IS NULL AND d.permission <> 'denied'
    AND public.push_session_open_v1(d.session_id)
  ON CONFLICT ON CONSTRAINT push_jobs_once_per_phone DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.push_messages SET state = CASE WHEN v_n > 0 THEN 'ready' ELSE 'no_phone' END, lease_until = NULL
  WHERE id = p_message_id AND state = 'lookup';
  RETURN v_n;
END;
$function$;

-- p_message: {title, body, data, kind, purpose, urgent, dedupe_key, ttl_seconds, picture, wide_picture,
--             channel, group, collapse, silent, buttons, url, badge}
CREATE FUNCTION public.push_enqueue_v1(p_app text, p_user_id uuid, p_message jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_id uuid;
  v_app public.push_apps%ROWTYPE;
  v_purpose text := COALESCE(p_message->>'purpose', 'update');
  v_nid text := p_message#>>'{data,notificationId}';
  v_fresh boolean;
  v_picture text;
  v_slugs jsonb;
  v_n integer;
BEGIN
  IF public.push_route_v1(p_app, p_user_id) <> 'mingla' THEN
    RETURN jsonb_build_object('route', 'provider');
  END IF;
  IF COALESCE(btrim(p_message->>'title'), '') = '' OR COALESCE(btrim(p_message->>'body'), '') = ''
     OR COALESCE(p_message->>'kind', '') = '' OR COALESCE(p_message->>'dedupe_key', '') = '' THEN
    RAISE EXCEPTION 'invalid_push_message' USING ERRCODE = 'PT400';
  END IF;
  SELECT * INTO STRICT v_app FROM public.push_apps WHERE app = p_app;

  BEGIN
    v_picture := public.push_picture_v1(p_message->'picture');
  EXCEPTION WHEN OTHERS THEN
    -- A push without its picture is still worth sending.
    RAISE WARNING 'push: picture lookup failed (%): %', SQLSTATE, SQLERRM;
  END;
  -- An unlisted event opens only by its web names, and an invitation may be to one. They are added
  -- here because the invitation's own data must match its claim word for word.
  IF p_message->>'kind' = 'offering_invitation'
     AND p_message#>>'{data,eventId}' ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN
    SELECT jsonb_build_object('brand_slug', b.slug, 'event_slug', e.slug) INTO v_slugs
    FROM public.events e JOIN public.brands b ON b.id = e.brand_id
    WHERE e.id = (p_message#>>'{data,eventId}')::uuid AND b.slug IS NOT NULL AND e.slug IS NOT NULL;
    IF v_slugs IS NOT NULL THEN p_message := jsonb_set(p_message, '{data}', (p_message->'data') || v_slugs); END IF;
  END IF;

  INSERT INTO public.push_messages
    (app, user_id, notification_id, kind, purpose, dedupe_key, content, urgent, expires_at)
  VALUES (p_app, p_user_id,
    CASE WHEN v_nid ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN v_nid::uuid END,
    p_message->>'kind', v_purpose, p_message->>'dedupe_key',
    (p_message - 'dedupe_key' - 'picture' - 'ttl_seconds') || jsonb_build_object('picture_url', v_picture),
    COALESCE((p_message->>'urgent')::boolean, true),
    now() + make_interval(secs => LEAST(GREATEST(COALESCE((p_message->>'ttl_seconds')::integer, 86400), 60), 259200)))
  ON CONFLICT ON CONSTRAINT push_messages_dedupe_key DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO STRICT v_id FROM public.push_messages
    WHERE app = p_app AND user_id = p_user_id AND dedupe_key = p_message->>'dedupe_key';
    RETURN jsonb_build_object('route', 'mingla', 'message_id', v_id, 'duplicate', true);
  END IF;

  -- Phones on app versions that register only with the old provider are read from it first. An
  -- update accepts an answer up to 10 minutes old, a promo up to a day.
  v_fresh := NOT v_app.provider_lookup OR EXISTS (
    SELECT 1 FROM public.push_lookups l WHERE l.app = p_app AND l.user_id = p_user_id
      AND l.checked_at > now() - CASE WHEN v_purpose = 'promo' THEN interval '24 hours' ELSE interval '10 minutes' END);
  IF v_fresh THEN
    v_n := public.push_make_jobs_v1(v_id);
    IF v_n = 0 THEN RETURN jsonb_build_object('route', 'mingla', 'message_id', v_id, 'phones', 0); END IF;
  END IF;
  PERFORM public.push_kick_v1('run');
  RETURN jsonb_build_object('route', 'mingla', 'message_id', v_id) ||
         CASE WHEN v_fresh THEN jsonb_build_object('phones', v_n) ELSE '{}'::jsonb END;
END;
$function$;

-- ── 7. Phones still registered only with the old provider ───────────────────
CREATE FUNCTION public.push_claim_lookups_v1(p_limit integer DEFAULT 20)
RETURNS TABLE (message_id uuid, app text, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
#variable_conflict use_column
BEGIN
  UPDATE public.push_messages SET state = 'expired', lease_until = NULL
  WHERE id IN (SELECT m.id FROM public.push_messages m WHERE m.state = 'lookup' AND m.expires_at <= now()
               LIMIT 1000 FOR UPDATE SKIP LOCKED);
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.push_messages m
    WHERE m.state = 'lookup' AND m.next_attempt_at <= now()
      AND (m.lease_until IS NULL OR m.lease_until < now())
    ORDER BY m.urgent DESC, m.next_attempt_at
    LIMIT LEAST(GREATEST(p_limit, 1), 100) FOR UPDATE SKIP LOCKED)
  UPDATE public.push_messages m
  SET lease_until = now() + interval '60 seconds', lookup_attempts = m.lookup_attempts + 1
  FROM due WHERE m.id = due.id
  RETURNING m.id, m.app, m.user_id;
END;
$function$;

-- p_phones: [{"platform","token"}] = every phone the old provider lists for this person now, or NULL
-- when it could not be asked (the message is tried again).
CREATE FUNCTION public.push_save_lookup_v1(p_app text, p_user_id uuid, p_phones jsonb, p_checked_at timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE m record; v_n integer := 0;
BEGIN
  IF p_phones IS NULL OR jsonb_typeof(p_phones) <> 'array' THEN
    UPDATE public.push_messages
    SET lease_until = NULL,
        next_attempt_at = now() + make_interval(secs => LEAST(5 * power(3, LEAST(lookup_attempts, 6))::integer, 1800))
    WHERE app = p_app AND user_id = p_user_id AND state = 'lookup';
    -- The old provider stayed silent three times: use the phones we already know.
    IF EXISTS (SELECT 1 FROM public.push_devices d WHERE d.app = p_app AND d.user_id = p_user_id
                 AND d.gone_at IS NULL AND d.permission <> 'denied') THEN
      FOR m IN SELECT id FROM public.push_messages
               WHERE app = p_app AND user_id = p_user_id AND state = 'lookup' AND lookup_attempts >= 3
               ORDER BY id FOR UPDATE LOOP
        v_n := v_n + public.push_make_jobs_v1(m.id);
      END LOOP;
    END IF;
    RETURN v_n;
  END IF;

  -- Never overrules a phone that has told us itself, or one registered after this answer was read.
  INSERT INTO public.push_devices AS d (app, user_id, platform, token, source, registered_at)
  SELECT DISTINCT ON (x.platform, x.token) p_app, p_user_id, x.platform, x.token, 'lookup', p_checked_at
  FROM (SELECT e->>'platform' AS platform,
               CASE WHEN e->>'platform' = 'ios' THEN lower(e->>'token') ELSE e->>'token' END AS token
        FROM jsonb_array_elements(p_phones) e) x
  WHERE x.platform IN ('ios', 'android') AND x.token !~ '\s' AND char_length(x.token) BETWEEN 32 AND 4096
  ON CONFLICT ON CONSTRAINT push_devices_phone_key DO UPDATE SET
    user_id = EXCLUDED.user_id, registered_at = EXCLUDED.registered_at,
    gone_at = CASE WHEN d.user_id = EXCLUDED.user_id THEN d.gone_at END,
    gone_reason = CASE WHEN d.user_id = EXCLUDED.user_id THEN d.gone_reason END
  WHERE d.source = 'lookup' AND d.registered_at < EXCLUDED.registered_at;

  -- A phone the provider no longer lists for this person signed out or was uninstalled.
  DELETE FROM public.push_devices d
  WHERE d.app = p_app AND d.user_id = p_user_id AND d.source = 'lookup' AND d.registered_at < p_checked_at;

  INSERT INTO public.push_lookups AS l (app, user_id, checked_at) VALUES (p_app, p_user_id, p_checked_at)
  ON CONFLICT (app, user_id) DO UPDATE SET checked_at = GREATEST(l.checked_at, EXCLUDED.checked_at);

  FOR m IN SELECT id FROM public.push_messages
           WHERE app = p_app AND user_id = p_user_id AND state = 'lookup' ORDER BY id FOR UPDATE LOOP
    v_n := v_n + public.push_make_jobs_v1(m.id);
  END LOOP;
  RETURN v_n;
END;
$function$;

-- ── 8. Send jobs ────────────────────────────────────────────────────────────
CREATE FUNCTION public.push_claim_jobs_v1(p_limit integer DEFAULT 100)
RETURNS TABLE (job_id uuid, lease_id uuid, message_id uuid, app text, apns_topic text, platform text,
               token text, content jsonb, urgent boolean, purpose text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
#variable_conflict use_column
DECLARE v_lease uuid := gen_random_uuid(); s public.push_sender_state%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.push_sender_state WHERE id;
  UPDATE public.push_jobs SET state = 'expired', finished_at = now(), lease_id = NULL, lease_until = NULL
  WHERE id IN (
    SELECT j.id FROM public.push_jobs j JOIN public.push_messages m ON m.id = j.message_id
    WHERE j.state = 'waiting' AND m.expires_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())
    LIMIT 1000 FOR UPDATE OF j SKIP LOCKED);
  -- The phone was signed out, removed or taken over by someone else after this push was queued.
  UPDATE public.push_jobs SET state = 'moved', finished_at = now(), lease_id = NULL, lease_until = NULL
  WHERE id IN (
    SELECT j.id FROM public.push_jobs j JOIN public.push_messages m ON m.id = j.message_id
    WHERE j.state = 'waiting' AND j.next_attempt_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())
      AND NOT EXISTS (SELECT 1 FROM public.push_devices d
                      WHERE d.id = j.device_id AND d.user_id = m.user_id AND d.gone_at IS NULL)
    LIMIT 1000 FOR UPDATE OF j SKIP LOCKED);

  RETURN QUERY
  WITH due AS (
    SELECT j.id FROM public.push_jobs j JOIN public.push_messages m ON m.id = j.message_id
    WHERE j.state = 'waiting' AND j.next_attempt_at <= now()
      AND (j.lease_until IS NULL OR j.lease_until < now())
      AND (j.platform <> 'ios' OR s.ios_held_until IS NULL OR s.ios_held_until < now())
      AND (j.platform <> 'android' OR s.android_held_until IS NULL OR s.android_held_until < now())
    ORDER BY m.urgent DESC, j.next_attempt_at
    LIMIT LEAST(GREATEST(p_limit, 1), 500) FOR UPDATE OF j SKIP LOCKED),
  taken AS (
    UPDATE public.push_jobs j
    SET lease_id = v_lease, lease_until = clock_timestamp() + interval '90 seconds', attempts = j.attempts + 1
    FROM due WHERE j.id = due.id
    RETURNING j.id, j.message_id, j.device_id, j.platform)
  SELECT t.id, v_lease, m.id, m.app, a.apns_topic, t.platform, d.token, m.content, m.urgent, m.purpose, m.expires_at
  FROM taken t
  JOIN public.push_messages m ON m.id = t.message_id
  JOIN public.push_apps a ON a.app = m.app
  JOIN public.push_devices d ON d.id = t.device_id AND d.user_id = m.user_id AND d.gone_at IS NULL;
END;
$function$;

-- p_results: [{job_id, lease_id, outcome, status, reason, provider_id, retry_after}]
-- outcome: accepted | retry | gone | refused | key_refused
CREATE FUNCTION public.push_finish_jobs_v1(p_results jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE r record; j public.push_jobs%ROWTYPE; v_n integer := 0; v_wait integer;
BEGIN
  FOR r IN SELECT * FROM jsonb_to_recordset(p_results) AS x(job_id uuid, lease_id uuid, outcome text,
             status integer, reason text, provider_id text, retry_after integer)
           ORDER BY job_id LOOP
    IF r.outcome IS NULL OR r.outcome NOT IN ('accepted', 'retry', 'gone', 'refused', 'key_refused') THEN
      RAISE EXCEPTION 'invalid_push_outcome';
    END IF;
    -- Only the worker that holds the lease may finish a job.
    SELECT * INTO j FROM public.push_jobs
    WHERE id = r.job_id AND lease_id = r.lease_id AND state = 'waiting' FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    v_n := v_n + 1;

    IF r.outcome = 'key_refused' THEN
      -- Our key, not this phone. Hold that provider, keep every phone and do not use up an attempt.
      UPDATE public.push_sender_state SET key_refused_at = now(),
        ios_held_until = CASE WHEN j.platform = 'ios' THEN now() + interval '5 minutes' ELSE ios_held_until END,
        android_held_until = CASE WHEN j.platform = 'android' THEN now() + interval '5 minutes' ELSE android_held_until END
      WHERE id;
      UPDATE public.push_jobs SET attempts = GREATEST(attempts - 1, 0), lease_id = NULL, lease_until = NULL,
        next_attempt_at = now() + interval '5 minutes', http_status = r.status, reason = left(r.reason, 120)
      WHERE id = j.id;
      CONTINUE;
    END IF;

    IF r.outcome = 'retry' AND j.attempts < 8 THEN
      v_wait := LEAST(GREATEST(COALESCE(r.retry_after, 0), 5 * power(3, j.attempts - 1)::integer), 3600);
      UPDATE public.push_jobs SET lease_id = NULL, lease_until = NULL,
        next_attempt_at = now() + make_interval(secs => v_wait), http_status = r.status, reason = left(r.reason, 120)
      WHERE id = j.id;
      CONTINUE;
    END IF;

    UPDATE public.push_jobs SET
      state = CASE r.outcome WHEN 'accepted' THEN 'accepted' WHEN 'gone' THEN 'gone' ELSE 'refused' END,
      finished_at = now(), lease_id = NULL, lease_until = NULL,
      http_status = r.status, reason = left(r.reason, 120), provider_id = left(r.provider_id, 300)
    WHERE id = j.id;
    IF r.outcome = 'gone' THEN
      UPDATE public.push_devices SET gone_at = now(), gone_reason = left(r.reason, 120)
      WHERE id = j.device_id AND registered_at < j.lease_until - interval '90 seconds';
    END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

-- ── 9. Keys, from Vault, at use time ────────────────────────────────────────
CREATE FUNCTION public.push_keys_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_name text; v_apns text; v_fcm text;
BEGIN
  SELECT name, decrypted_secret INTO v_name, v_apns FROM vault.decrypted_secrets
  WHERE name LIKE 'mingla\_push\_apns\_key\_%' ORDER BY created_at DESC LIMIT 1;
  SELECT decrypted_secret INTO v_fcm FROM vault.decrypted_secrets
  WHERE name = 'mingla_push_fcm_service_account' LIMIT 1;
  RETURN jsonb_build_object(
    'apns_key_id', substr(v_name, char_length('mingla_push_apns_key_') + 1),
    'apns_key', v_apns, 'fcm_account', v_fcm);
END;
$function$;

-- ── 10. Health ──────────────────────────────────────────────────────────────
CREATE FUNCTION public.push_health_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_problems text[] := '{}'; v_wait integer; v_done integer; v_bad integer; a record; v_sent integer; v_taps integer; v_usual numeric;
BEGIN
  SELECT count(*) INTO v_wait FROM (
    SELECT 1 FROM public.push_jobs WHERE state = 'waiting' AND next_attempt_at < now() - interval '10 minutes'
    UNION ALL
    SELECT 1 FROM public.push_messages WHERE state = 'lookup' AND created_at < now() - interval '10 minutes') w;
  IF v_wait > 0 THEN v_problems := v_problems || format('waiting:%s pushes have waited more than 10 minutes', v_wait); END IF;
  IF EXISTS (SELECT 1 FROM public.push_sender_state WHERE key_refused_at > now() - interval '15 minutes') THEN
    v_problems := v_problems || 'key:Apple or Google refused our key, so pushes are on hold'::text;
  END IF;
  SELECT count(*) FILTER (WHERE state IN ('accepted', 'refused')), count(*) FILTER (WHERE state = 'refused')
    INTO v_done, v_bad FROM public.push_jobs WHERE finished_at > now() - interval '1 hour';
  IF v_done >= 20 AND v_bad > v_done * 0.05 THEN
    v_problems := v_problems || format('refused:%s of %s pushes were refused in the last hour', v_bad, v_done);
  END IF;
  -- Accepted is not proof of arrival: compare taps with this app's own normal level.
  FOR a IN SELECT app FROM public.push_apps ORDER BY app LOOP
    SELECT count(*), count(*) FILTER (WHERE n.push_clicked) INTO v_sent, v_taps
    FROM public.push_messages m JOIN public.notifications n ON n.id = m.notification_id
    WHERE m.app = a.app AND m.state = 'ready' AND m.created_at > now() - interval '24 hours';
    CONTINUE WHEN v_sent < 50 OR v_taps > 0;
    SELECT count(*) / 14.0 INTO v_usual FROM public.notifications n
    WHERE n.push_clicked AND n.push_clicked_at BETWEEN now() - interval '15 days' AND now() - interval '1 day'
      AND (CASE WHEN n.type LIKE 'business.%' OR n.type LIKE 'stripe.%' OR n.type LIKE 'admin.%'
                THEN 'business' ELSE 'consumer' END) = a.app;
    IF v_usual >= 1 THEN
      v_problems := v_problems || format('taps:%s pushes went to the %s app in 24 hours and nobody tapped one', v_sent, a.app);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('problems', to_jsonb(v_problems));
END;
$function$;

-- Returns the problems to email now: a new set at once, the same set again after 6 hours.
CREATE FUNCTION public.push_claim_alert_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_problems jsonb := public.push_health_v1()->'problems'; v_print text; s public.push_sender_state%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.push_sender_state WHERE id FOR UPDATE;
  SELECT string_agg(split_part(p, ':', 1), ',' ORDER BY p) INTO v_print FROM jsonb_array_elements_text(v_problems) p;
  IF v_print IS NULL THEN
    UPDATE public.push_sender_state SET alert_fingerprint = NULL WHERE id;
    RETURN '[]'::jsonb;
  END IF;
  IF s.alert_fingerprint = v_print AND s.alert_at > now() - interval '6 hours' THEN RETURN '[]'::jsonb; END IF;
  UPDATE public.push_sender_state SET alert_fingerprint = v_print, alert_at = now() WHERE id;
  RETURN (SELECT jsonb_agg(substr(p, strpos(p, ':') + 1)) FROM jsonb_array_elements_text(v_problems) p);
END;
$function$;

-- An alert whose email failed is offered again on the next check.
CREATE FUNCTION public.push_release_alert_v1()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$ UPDATE public.push_sender_state SET alert_fingerprint = NULL, alert_at = NULL WHERE id; $function$;

-- ── 10b. New moments, each switched off on its own ──────────────────────────
-- A moment is something people used to hear nothing about ("table_booked", "event_day_team"). Its
-- code runs only for people push_moment_on_v1 says yes to: everyone once enabled, else the testers.
CREATE TABLE public.push_moments (
  moment text PRIMARY KEY CHECK (moment ~ '^[a-z][a-z0-9_]{2,63}$'),
  about text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  -- Nothing that happened before this instant is ever announced.
  enabled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.push_moment_testers (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.push_moments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_moment_testers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_moments, public.push_moment_testers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.push_moments TO service_role;

CREATE FUNCTION public.push_moment_stamp_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
BEGIN
  NEW.updated_at := now();
  IF NEW.enabled AND NOT OLD.enabled THEN NEW.enabled_at := now(); END IF;
  IF NOT NEW.enabled THEN NEW.enabled_at := NULL; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER push_moments_stamp BEFORE UPDATE ON public.push_moments
  FOR EACH ROW EXECUTE FUNCTION public.push_moment_stamp_v1();

-- p_happened_at: when the thing happened; leave it out for reminders that are due now.
CREATE FUNCTION public.push_moment_on_v1(p_moment text, p_user_id uuid, p_happened_at timestamptz DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.push_moments m WHERE m.moment = p_moment
      AND ((m.enabled AND (p_happened_at IS NULL OR p_happened_at >= m.enabled_at))
           OR EXISTS (SELECT 1 FROM public.push_moment_testers t WHERE t.user_id = p_user_id)));
$function$;

-- True when anyone could be told, so a trigger or job can leave early.
CREATE FUNCTION public.push_moment_live_v1(p_moment text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.push_moments m WHERE m.moment = p_moment
                   AND (m.enabled OR EXISTS (SELECT 1 FROM public.push_moment_testers)));
$function$;

-- ── 11. The one-minute sweep ────────────────────────────────────────────────
CREATE FUNCTION public.push_sweep_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_kicked boolean := false; v_health boolean := false; v_deleted integer := 0;
BEGIN
  -- Nothing on our sender and nothing queued: one cheap read and out.
  IF NOT EXISTS (SELECT 1 FROM public.push_apps WHERE percent > 0)
     AND NOT EXISTS (SELECT 1 FROM public.push_test_people)
     AND NOT EXISTS (SELECT 1 FROM public.push_messages) THEN
    RETURN jsonb_build_object('idle', true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_jobs WHERE state = 'waiting' AND next_attempt_at <= now()
               AND (lease_until IS NULL OR lease_until < now()))
     OR EXISTS (SELECT 1 FROM public.push_messages WHERE state = 'lookup' AND next_attempt_at <= now()
               AND (lease_until IS NULL OR lease_until < now())) THEN
    v_kicked := public.push_kick_v1('run');
  END IF;
  UPDATE public.push_sender_state SET alert_kicked_at = now()
  WHERE id AND (alert_kicked_at IS NULL OR alert_kicked_at < now() - interval '10 minutes');
  IF FOUND THEN
    v_health := jsonb_array_length(public.push_health_v1()->'problems') > 0;
    IF v_health THEN PERFORM public.push_kick_v1('health');
    ELSE UPDATE public.push_sender_state SET alert_fingerprint = NULL WHERE id AND alert_fingerprint IS NOT NULL; END IF;
    DELETE FROM public.push_messages WHERE id IN (
      SELECT id FROM public.push_messages WHERE created_at < now() - interval '30 days' LIMIT 5000);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    DELETE FROM public.push_devices WHERE gone_at < now() - interval '30 days';
  END IF;
  RETURN jsonb_build_object('kicked', v_kicked, 'health', v_health, 'deleted', v_deleted);
END;
$function$;

-- ── 12. Who may call what ───────────────────────────────────────────────────
DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
           AND p.proname IN ('push_route_v1','register_push_device','unregister_push_device','push_session_open_v1','push_picture_v1',
             'push_kick_v1','push_make_jobs_v1','push_enqueue_v1','push_claim_lookups_v1','push_save_lookup_v1',
             'push_claim_jobs_v1','push_finish_jobs_v1','push_keys_v1','push_health_v1','push_claim_alert_v1',
             'push_release_alert_v1','push_sweep_v1','push_moment_stamp_v1','push_moment_on_v1',
             'push_moment_live_v1') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION public.register_push_device(text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_push_device(text, text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_route_v1(text, uuid), public.push_enqueue_v1(text, uuid, jsonb),
  public.push_claim_lookups_v1(integer), public.push_save_lookup_v1(text, uuid, jsonb, timestamptz),
  public.push_claim_jobs_v1(integer), public.push_finish_jobs_v1(jsonb), public.push_keys_v1(),
  public.push_claim_alert_v1(), public.push_release_alert_v1(),
  public.push_moment_on_v1(text, uuid, timestamptz), public.push_moment_live_v1(text) TO service_role;

-- ── 13. Schedule ────────────────────────────────────────────────────────────
SELECT cron.schedule('issue_4931_push_sweep', '* * * * *', $job$SELECT public.push_sweep_v1()$job$);
INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status)
VALUES ('issue_4931_push_sweep', '* * * * *', true, 'C', false, '20290317104931_issue_4931_push_sender.sql', 'live')
ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
  money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;

COMMIT;
