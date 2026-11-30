-- #4677 part B (server): an error a Host user sees opens or counts one Work
-- request.
--
-- 1. ops_work_tickets.created_from gains 'app_error' (a superset CHECK).
-- 2. ops_request_settings: ONE config row naming the default owner and
--    watcher of requests nobody picked people for (app errors, and in the
--    next migration host conversations). Emails, read through the team
--    directory at use time; not a secret, no user ids. Seeded from the
--    active team directory (Kunle owner, Taofeek watcher) when they are on
--    it; when a named person is not on the team the request falls back to
--    the first active Support lead, then the first active admin
--    (ops_default_watcher), and is never made without one owner and one
--    watcher who differ.
-- 3. ops_app_error_reports (one row per fingerprint surface:screen:code, the
--    request card it counts on, how many times it was seen) and
--    ops_app_error_hits (who, which brand, which reference, when: ids only,
--    never message text). Both RLS on, no policies, no client grants.
-- 4. public.report_app_error(p_payload jsonb): SECURITY DEFINER, search_path
--    pinned, EXECUTE for authenticated only. Every field is validated and
--    trimmed; code, screen and surface are short tokens and anything else is
--    refused. 30 reports per user per hour, then {ok:false,
--    reason:'rate_limited'}. A brand the caller is not a member of is
--    dropped. The first report of a fingerprint opens one request card
--    (kind ticket, created_from app_error, title in plain English); later
--    reports add one to its seen count and one hit row. It never raises to
--    the client: its own failures come back as {ok:false, reason}.
-- 5. ops_ticket_json adds an app_error object (fingerprint parts and seen
--    count, no user ids) for app_error tickets only; every other ticket's
--    JSON is unchanged.
--
-- Additive. No production data is changed except the one settings row.

-- ─────────────────────────────────────────────────────────────────────────
-- 1. created_from
-- ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.ops_work_tickets DROP CONSTRAINT ops_work_tickets_created_from_check,
  ADD CONSTRAINT ops_work_tickets_created_from_check CHECK (created_from IN ('conversation','board','brand_group','app_error'));

-- ─────────────────────────────────────────────────────────────────────────
-- 2. Default people for requests
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE public.ops_request_settings (
  id                    boolean PRIMARY KEY DEFAULT true CHECK (id),
  default_owner_email   text CHECK (default_owner_email IS NULL OR (default_owner_email = lower(btrim(default_owner_email)) AND default_owner_email LIKE '%@%')),
  default_watcher_email text CHECK (default_watcher_email IS NULL OR (default_watcher_email = lower(btrim(default_watcher_email)) AND default_watcher_email LIKE '%@%')),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            text
);
ALTER TABLE public.ops_request_settings ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_request_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_request_settings TO service_role;
COMMENT ON TABLE public.ops_request_settings IS
  '#4677: the one row naming who owns and watches a Work request nobody picked people for (app errors, host conversations). Emails, checked against the active team at use time. Not a secret.';

-- Seed from the team directory: the one active person whose address starts
-- with the name, else nothing (the fallbacks then apply).
INSERT INTO public.ops_request_settings (id, default_owner_email, default_watcher_email, updated_by)
SELECT true,
  (SELECT min(d.email) FROM public.admin_team_directory() d WHERE d.status = 'active' AND split_part(d.email, '@', 1) ~ '^kunle([._+-]|$)'
     HAVING count(*) = 1),
  (SELECT min(d.email) FROM public.admin_team_directory() d WHERE d.status = 'active' AND split_part(d.email, '@', 1) ~ '^taofeek([._+-]|$)'
     HAVING count(*) = 1),
  'migration:20281218004677'
ON CONFLICT (id) DO NOTHING;

-- The owner and the watcher of a request nobody picked people for: the
-- configured people while they are on the team, else the first active
-- Support lead, else the first active admin; the watcher is never the owner.
-- Either may be NULL only when the team has fewer than two active people.
CREATE FUNCTION public.issue_4677_request_people(OUT owner_email text, OUT watcher_email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.ops_request_settings;
BEGIN
  SELECT * INTO s FROM public.ops_request_settings x WHERE x.id;
  owner_email := public.ops_team_email(s.default_owner_email);
  IF owner_email IS NULL THEN
    SELECT public.ops_team_email(u.email) INTO owner_email
      FROM public.support_staff st JOIN auth.users u ON u.id = st.user_id
     WHERE st.enabled AND st.role = 'lead' AND public.ops_team_email(u.email) IS NOT NULL
     ORDER BY st.created_at, u.email LIMIT 1;
  END IF;
  IF owner_email IS NULL THEN
    owner_email := public.ops_default_watcher(NULL, ARRAY[]::text[]);
  END IF;
  watcher_email := public.ops_default_watcher(owner_email, ARRAY[s.default_watcher_email]::text[]);
  IF watcher_email IS NOT DISTINCT FROM owner_email THEN watcher_email := NULL; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_people() FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 3. Reports
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE public.ops_app_error_reports (
  fingerprint   text PRIMARY KEY CHECK (char_length(fingerprint) BETWEEN 5 AND 200),
  surface       text NOT NULL,
  screen        text NOT NULL,
  code          text NOT NULL,
  card_id       uuid REFERENCES public.ops_work_cards(id) ON DELETE SET NULL,
  seen_count    integer NOT NULL DEFAULT 0 CHECK (seen_count >= 0),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_app_version text,
  last_platform text
);
CREATE INDEX ops_app_error_reports_card ON public.ops_app_error_reports (card_id) WHERE card_id IS NOT NULL;
ALTER TABLE public.ops_app_error_reports ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_reports TO service_role;
COMMENT ON TABLE public.ops_app_error_reports IS
  '#4677: one row per app error fingerprint (surface:screen:code): the Work request it counts on and how often it was seen. No message text, no user data.';

CREATE TABLE public.ops_app_error_hits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fingerprint  text NOT NULL REFERENCES public.ops_app_error_reports(fingerprint) ON DELETE CASCADE,
  user_id      uuid NOT NULL,
  brand_id     uuid,
  reference    text,
  route        text,
  app_version  text,
  platform     text,
  card_id      uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ops_app_error_hits_user_time ON public.ops_app_error_hits (user_id, created_at DESC);
CREATE INDEX ops_app_error_hits_fingerprint ON public.ops_app_error_hits (fingerprint, created_at DESC);
ALTER TABLE public.ops_app_error_hits ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_hits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_hits TO service_role;
COMMENT ON TABLE public.ops_app_error_hits IS
  '#4677: one row per accepted app error report (reporter user id, brand id, reference, time, version, platform). Ids only, never message text. Also the per-user rate-limit window.';

-- Plain words for a token: "mingla_tos_not_accepted" -> "tos not accepted".
CREATE FUNCTION public.issue_4677_token_words(p_token text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(COALESCE(p_token, ''), '^mingla[_.:-]', ''), '[_.:-]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;
REVOKE ALL ON FUNCTION public.issue_4677_token_words(text) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 4. report_app_error
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.report_app_error(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_token constant text := '^[a-z0-9][a-z0-9_.:-]{0,63}$';
  v_uid uuid := auth.uid();
  v_surface text; v_screen text; v_code text; v_ref text; v_route text; v_version text; v_platform text;
  v_brand uuid; v_fp text; v_recent integer; r public.ops_app_error_reports; c public.ops_work_cards;
  v_people record; v_title text; v_today date := public.ops_today(NULL); v_event uuid; v_open boolean;
  v_brand_label text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  -- Required tokens: refused when not a short token.
  v_surface := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'surface') = 'string' THEN p_payload->>'surface' END));
  v_screen  := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'screen')  = 'string' THEN p_payload->>'screen'  END));
  v_code    := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'code')    = 'string' THEN p_payload->>'code'    END));
  IF v_surface IS NULL OR v_surface !~ '^[a-z][a-z0-9_-]{0,31}$'
     OR v_screen IS NULL OR v_screen !~ c_token
     OR v_code IS NULL OR v_code !~ c_token THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  -- Optional fields: kept only when well formed, otherwise dropped.
  v_ref := btrim(CASE WHEN jsonb_typeof(p_payload->'reference') = 'string' THEN p_payload->>'reference' END);
  IF v_ref !~ '^[A-Za-z0-9_-]{4,64}$' THEN v_ref := NULL; END IF;
  v_route := btrim(CASE WHEN jsonb_typeof(p_payload->'route') = 'string' THEN p_payload->>'route' END);
  IF v_route !~ '^/[A-Za-z0-9/_.\[\]()-]{0,199}$' THEN v_route := NULL; END IF;
  v_version := btrim(CASE WHEN jsonb_typeof(p_payload->'app_version') = 'string' THEN p_payload->>'app_version' END);
  IF v_version !~ '^[0-9A-Za-z.+-]{1,32}$' THEN v_version := NULL; END IF;
  v_platform := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'platform') = 'string' THEN p_payload->>'platform' END));
  IF v_platform IS NULL OR v_platform NOT IN ('ios','android','web') THEN v_platform := NULL; END IF;
  -- A brand the caller is not a member of is dropped, never trusted.
  IF jsonb_typeof(p_payload->'brand_id') = 'string' AND public.ops_is_uuid(p_payload->>'brand_id') THEN
    v_brand := (p_payload->>'brand_id')::uuid;
    IF NOT COALESCE(public.issue_4382_is_brand_member(v_brand, v_uid), false) THEN v_brand := NULL; END IF;
  END IF;

  -- 30 reports per person per hour.
  SELECT count(*) INTO v_recent FROM public.ops_app_error_hits h
   WHERE h.user_id = v_uid AND h.created_at > now() - interval '1 hour';
  IF v_recent >= 30 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;

  v_fp := v_surface || ':' || v_screen || ':' || v_code;
  INSERT INTO public.ops_app_error_reports (fingerprint, surface, screen, code)
  VALUES (v_fp, v_surface, v_screen, v_code) ON CONFLICT (fingerprint) DO NOTHING;
  SELECT * INTO r FROM public.ops_app_error_reports x WHERE x.fingerprint = v_fp FOR UPDATE;

  -- The request it counts on: the one open card, else a new one.
  SELECT (w.status <> 'done' AND w.archived_at IS NULL) INTO v_open FROM public.ops_work_cards w WHERE w.id = r.card_id;
  IF NOT COALESCE(v_open, false) THEN
    SELECT * INTO v_people FROM public.issue_4677_request_people();
    IF v_people.owner_email IS NOT NULL AND v_people.watcher_email IS NOT NULL THEN
      v_title := left(format('From the app: %s on %s', public.issue_4677_token_words(v_code), initcap(public.issue_4677_token_words(v_screen))), 150);
      IF char_length(v_title) < 3 OR public.crm_name_key(v_title) = '' THEN v_title := 'From the app: an error'; END IF;
      IF EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.title_key = public.crm_name_key(v_title)
                   AND w.status <> 'done' AND w.archived_at IS NULL AND w.parent_id IS NULL) THEN
        v_title := left(v_title, 140) || ' (' || left(md5(v_fp), 6) || ')';
      END IF;
      INSERT INTO public.ops_work_cards (title, instructions, done_means, status, kind, due_on, due_source, sprint_id, plan,
        created_by, created_via, updated_by, updated_via, auto_key)
      VALUES (v_title,
        left(format('Hosts saw an error in the %s app on the %s screen (code %s). Find the cause, fix it or explain it, and close this request. Reporters are counted on the request; no message text is kept.',
          v_surface, public.issue_4677_token_words(v_screen), v_code), 4000),
        'The error is fixed or explained, and hosts who wrote in were told.',
        'todo', 'ticket', v_today + 7, 'explicit', public.ops_sprint_ensure(v_today), '[]'::jsonb,
        'system@usemingla.com', 'system', 'system@usemingla.com', 'system',
        'app_error:' || left(md5(v_fp), 24))
      RETURNING * INTO c;
      INSERT INTO public.ops_work_tickets (card_id, ticket_type, product_area, created_from)
      VALUES (c.id, 'bug', CASE v_surface WHEN 'host' THEN 'Host app' WHEN 'business' THEN 'Host app' WHEN 'explorer' THEN 'Explorer app' ELSE initcap(v_surface) END, 'app_error');
      PERFORM public.ops_people_set(c.id, ARRAY[v_people.owner_email], ARRAY[v_people.watcher_email], 'system@usemingla.com', NULL);
      IF v_brand IS NOT NULL THEN
        v_brand_label := public.ops_link_label('brand', v_brand);
        IF v_brand_label IS NOT NULL THEN
          INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
          VALUES (c.id, 'brand', v_brand, v_brand_label, 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
        END IF;
      END IF;
      v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(c.id), NULL, c.revision);
      PERFORM public.ops_notify_people(c.id, v_event, ARRAY[v_people.owner_email, v_people.watcher_email], 'system@usemingla.com',
        format('New request from the app: %s', c.title), 'alert');
      PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', c.id, 'work_card', c.id,
        format('Mingla added ticket T%s: %s', c.number, c.title), jsonb_build_object('app_error', v_fp));
      UPDATE public.ops_app_error_reports SET card_id = c.id,
             -- a new episode after a closed request counts afresh; sightings with no request yet are kept
             seen_count = CASE WHEN r.card_id IS NULL THEN seen_count ELSE 0 END,
             first_seen_at = CASE WHEN r.card_id IS NULL THEN first_seen_at ELSE now() END
       WHERE fingerprint = v_fp;
      r.card_id := c.id;
    END IF;
  END IF;

  UPDATE public.ops_app_error_reports
     SET seen_count = seen_count + 1, last_seen_at = now(),
         last_app_version = COALESCE(v_version, last_app_version), last_platform = COALESCE(v_platform, last_platform)
   WHERE fingerprint = v_fp;
  INSERT INTO public.ops_app_error_hits (fingerprint, user_id, brand_id, reference, route, app_version, platform, card_id)
  VALUES (v_fp, v_uid, v_brand, v_ref, v_route, v_version, v_platform, r.card_id);
  RETURN jsonb_build_object('ok', true, 'request', r.card_id IS NOT NULL);
EXCEPTION WHEN others THEN
  RAISE WARNING 'report_app_error: not recorded (% %)', SQLSTATE, SQLERRM;
  RETURN jsonb_build_object('ok', false, 'reason', 'unavailable');
END;
$$;
REVOKE ALL ON FUNCTION public.report_app_error(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_app_error(jsonb) TO authenticated;
COMMENT ON FUNCTION public.report_app_error(jsonb) IS
  '#4677 part B. A signed-in user reports an error they saw: {reference, code, screen, route, brand_id, app_version, platform, surface}. Tokens validated, 30 per user per hour, non-member brand dropped, fingerprint surface:screen:code opens one Work request (kind ticket, created_from app_error) and counts later reports. Never raises; returns {ok, reason?}.';

-- ─────────────────────────────────────────────────────────────────────────
-- 5. The ticket object
-- ─────────────────────────────────────────────────────────────────────────
-- From its latest definition (20281121034420, #4420). #4677: an app_error
-- ticket also carries app_error {surface, screen, code, seen_count,
-- last_seen_at, app_version, platform}; every other ticket is unchanged.
CREATE OR REPLACE FUNCTION public.ops_ticket_json(p_card_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('type', t.ticket_type, 'product_area', t.product_area, 'created_from', t.created_from,
           'reporter_count', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = t.card_id AND l.kind = 'support_conversation'),
           'source_signal_id', t.source_signal_id)
         || CASE WHEN t.created_from = 'app_error' THEN jsonb_build_object('app_error',
              (SELECT jsonb_build_object('surface', r.surface, 'screen', r.screen, 'code', r.code, 'seen_count', r.seen_count,
                        'last_seen_at', r.last_seen_at, 'app_version', r.last_app_version, 'platform', r.last_platform)
                 FROM public.ops_app_error_reports r WHERE r.card_id = t.card_id ORDER BY r.last_seen_at DESC LIMIT 1))
            ELSE '{}'::jsonb END
    FROM public.ops_work_tickets t WHERE t.card_id = p_card_id;
$$;
REVOKE ALL ON FUNCTION public.ops_ticket_json(uuid) FROM PUBLIC, anon, authenticated;
