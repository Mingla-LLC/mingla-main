-- #4677 part B (server): an error a Host user sees opens or counts one Work
-- request.
--
-- 1. ops_work_tickets.created_from gains 'app_error' (a superset CHECK).
-- 2. ops_request_settings: ONE config row listing the owners of every
--    request nobody picked people for (app errors, and in the next migration
--    host conversations and the backfilled ones). Emails, read through the
--    team directory at use time; not a secret, no user ids. Seeded from the
--    active team directory by plain address prefix (Seth and Taofeek, Seth's
--    call on #4677; issue_4677_default_owner_guess), with a WARNING in the
--    apply log when fewer than two are found. Each listed owner still on
--    the team owns the request; if only one is, that one owns it. The #4571 invariant
--    (ops-card-owners-and-watchers) still needs one watcher who is not an
--    owner on an open card: issue_4677_request_people picks the first other
--    active teammate (Support lead, Support staff, admin, anyone); only when
--    nobody else is active does the second owner become the watcher. With no
--    owner on the team, no card can be made: the request is listed unowned
--    in the Support panel instead (never dropped).
-- 3. ops_app_error_reports (one row per fingerprint surface:screen:code, the
--    request card it counts on, how many times it was seen) and
--    ops_app_error_hits (who, which brand, which reference, when: ids only,
--    never message text). Both RLS on, no policies, no client grants.
-- 4. public.report_app_error(p_payload jsonb): SECURITY DEFINER, search_path
--    pinned, EXECUTE for authenticated only, and it acts only for a member of
--    a Host brand (brand_team_members, accepted) or an active teammate (admin
--    or Support staff); anyone else gets {ok:false, reason:'not_allowed'}.
--    Every field is validated and trimmed: the surface is 'host', code and
--    screen are short tokens with no ':' (so surface:screen:code can never be
--    read two ways), and anything else is refused. Limits, each answered
--    {ok:false, reason:'rate_limited'} with nothing written: 30 reports per
--    user per hour; 5 NEW errors per user per day (a report that would add a
--    fingerprint or open a request card); 200 reports per error per hour from
--    everyone. A brand the caller is not a member of is dropped. The first
--    report of a fingerprint opens one request card (kind ticket,
--    created_from app_error); later reports add one to its seen count and one
--    hit row. Titles never repeat the caller's words: they come from a
--    server-side map of known codes and screens, else "A Host app screen
--    showed an error"; the code and screen stay metadata on the request (the
--    From the app box). The owner and watcher are told when the request opens
--    and when it is seen 10, 100 and 1,000 times, never on every report. It
--    never raises to the client: its own failures come back as {ok:false,
--    reason}.
-- 5. ops_ticket_json adds an app_error object (fingerprint parts, their plain
--    labels and seen count, no user ids) for app_error tickets only; every
--    other ticket's JSON is unchanged.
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
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  owner_emails text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK (cardinality(owner_emails) <= 10 AND array_position(owner_emails, NULL) IS NULL),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);
ALTER TABLE public.ops_request_settings ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_request_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_request_settings TO service_role;
COMMENT ON TABLE public.ops_request_settings IS
  '#4677: the one row listing who owns a Work request nobody picked people for (app errors, host conversations). Emails, checked against the active team at use time. Not a secret.';

-- The default owners guessed from the team directory: for each name, the
-- active person whose address (before the @) starts with it, plainly, so
-- 'taofeek' finds taofeek@, taofeek.x@ and taofeekobafemibabatunde@ alike.
-- Invited, removed and suspended people never count. When several active
-- addresses start with a name, the exact one wins, then one with a separator
-- straight after the name, then the shortest. One person is listed once,
-- order kept. An admin changes the list later in the Support panel (Default
-- owners, issue_4677_default_owners_set in the next migration).
CREATE FUNCTION public.issue_4677_default_owner_guess(p_names text[]) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((SELECT array_agg(z.email ORDER BY z.o) FROM (
    SELECT DISTINCT ON (g.email) g.email, g.o FROM (
      SELECT u.o, (SELECT d.email FROM public.admin_team_directory() d
                    WHERE d.status = 'active' AND starts_with(lower(split_part(d.email, '@', 1)), n.name)
                    ORDER BY (lower(split_part(d.email, '@', 1)) = n.name) DESC,
                             (lower(split_part(d.email, '@', 1)) ~ ('^' || n.name || '[._+-]')) DESC,
                             length(d.email), d.email
                    LIMIT 1) AS email
        FROM unnest(COALESCE(p_names, ARRAY[]::text[])) WITH ORDINALITY u(raw, o)
        CROSS JOIN LATERAL (SELECT lower(btrim(COALESCE(u.raw, ''))) AS name) n
       WHERE n.name ~ '^[a-z0-9]+$') g
     WHERE g.email IS NOT NULL
     ORDER BY g.email, g.o) z), ARRAY[]::text[])
$$;
REVOKE ALL ON FUNCTION public.issue_4677_default_owner_guess(text[]) FROM PUBLIC, anon, authenticated;

-- Seed: Seth and Taofeek (Seth's call on #4677).
INSERT INTO public.ops_request_settings (id, owner_emails, updated_by)
SELECT true, public.issue_4677_default_owner_guess(ARRAY['seth', 'taofeek']), 'migration:20281218004677'
ON CONFLICT (id) DO NOTHING;

-- Loud when the seed did not find both: the apply log says so, and the
-- Support panel shows a warning until an admin sets Default owners.
DO $$
DECLARE v_list text[];
BEGIN
  SELECT x.owner_emails INTO v_list FROM public.ops_request_settings x WHERE x.id;
  IF cardinality(COALESCE(v_list, ARRAY[]::text[])) < 2 THEN
    RAISE WARNING '#4677: only % default request owner(s) found (%); set Default owners in the Support panel.',
      cardinality(COALESCE(v_list, ARRAY[]::text[])), COALESCE(array_to_string(v_list, ', '), 'none');
  END IF;
END;
$$;

-- Everyone active on the team who could watch a request, best first: Support
-- leads, other Support staff, admins (owners first), then anyone active.
CREATE FUNCTION public.issue_4677_team_candidates() RETURNS TABLE (email text, rank integer, since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.email, x.rank, x.since FROM (
    SELECT public.ops_team_email(u.email) AS email, CASE WHEN st.role = 'lead' THEN 1 ELSE 2 END AS rank, st.created_at AS since
      FROM public.support_staff st JOIN auth.users u ON u.id = st.user_id
     WHERE st.enabled
    UNION ALL
    SELECT public.ops_team_email(au.email), CASE WHEN au.role = 'owner' THEN 3 ELSE 4 END, COALESCE(au.accepted_at, au.created_at)
      FROM public.admin_users au WHERE au.status = 'active'
    UNION ALL
    SELECT d.email, 5, NULL::timestamptz FROM public.admin_team_directory() d WHERE d.status = 'active'
  ) x
  WHERE x.email IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.issue_4677_team_candidates() FROM PUBLIC, anon, authenticated;

-- The owners and the watcher of a request nobody picked people for.
-- Owners: the listed owners still on the team, plus p_owner (a
-- conversation's assignee) when on the team. Watcher (#4571 needs one who is
-- not an owner): p_prefer, then the first other active teammate
-- (issue_4677_team_candidates); when nobody else is active and there are two
-- owners, the last owner watches instead. owners is empty (no card can be
-- made) only when nobody listed, and no assignee, is on the team.
CREATE FUNCTION public.issue_4677_request_people(p_owner text DEFAULT NULL, p_prefer text[] DEFAULT ARRAY[]::text[],
  OUT owners text[], OUT watcher_email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_list text[];
BEGIN
  SELECT x.owner_emails INTO v_list FROM public.ops_request_settings x WHERE x.id;
  SELECT COALESCE(array_agg(e ORDER BY o), ARRAY[]::text[]) INTO owners FROM (
    SELECT DISTINCT ON (public.ops_team_email(c.x)) public.ops_team_email(c.x) AS e, c.o
      FROM unnest(COALESCE(v_list, ARRAY[]::text[]) || ARRAY[p_owner]) WITH ORDINALITY c(x, o)
     WHERE public.ops_team_email(c.x) IS NOT NULL
     ORDER BY public.ops_team_email(c.x), c.o) z;
  owners := owners[1:10];
  IF cardinality(owners) = 0 THEN RETURN; END IF;
  SELECT public.ops_team_email(c.x) INTO watcher_email
    FROM unnest(COALESCE(p_prefer, ARRAY[]::text[])) WITH ORDINALITY c(x, o)
   WHERE public.ops_team_email(c.x) IS NOT NULL AND NOT (public.ops_team_email(c.x) = ANY (owners))
   ORDER BY c.o LIMIT 1;
  IF watcher_email IS NULL THEN
    -- The first active teammate who is not an owner.
    SELECT t.email INTO watcher_email FROM public.issue_4677_team_candidates() t
     WHERE NOT (t.email = ANY (owners)) ORDER BY t.rank, t.since NULLS LAST, t.email LIMIT 1;
  END IF;
  IF watcher_email IS NULL AND cardinality(owners) > 1 THEN
    watcher_email := owners[cardinality(owners)];
    owners := owners[1:cardinality(owners) - 1];
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_people(text, text[]) FROM PUBLIC, anon, authenticated;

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
  opened       boolean NOT NULL DEFAULT false,  -- this report added its fingerprint or opened its request
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ops_app_error_hits_user_time ON public.ops_app_error_hits (user_id, created_at DESC);
CREATE INDEX ops_app_error_hits_fingerprint ON public.ops_app_error_hits (fingerprint, created_at DESC);
ALTER TABLE public.ops_app_error_hits ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_hits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_hits TO service_role;
COMMENT ON TABLE public.ops_app_error_hits IS
  '#4677: one row per accepted app error report (reporter user id, brand id, reference, time, version, platform). Ids only, never message text. Also the rate-limit windows (per user, new errors per user, per error).';

-- Plain words for the codes and screens the Host app reports. Server-side
-- maps: a request title is built only from these, never from the caller's
-- tokens. An unknown code or screen has no label (NULL).
CREATE FUNCTION public.issue_4677_code_label(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_code
    WHEN 'mingla_tos_not_accepted' THEN 'Organiser Terms not accepted'
    WHEN 'not_authenticated' THEN 'Signed out part way'
    WHEN 'authentication_required' THEN 'Signed out part way'
    WHEN 'insufficient_event_permission' THEN 'Permission refused'
    WHEN 'insufficient_brand_permission' THEN 'Permission refused'
    WHEN 'permission_denied' THEN 'Permission refused'
    WHEN 'forbidden' THEN 'Permission refused'
    WHEN 'not_a_member' THEN 'No longer on the brand team'
    WHEN 'brand_not_found' THEN 'Brand not found'
    WHEN 'event_not_found' THEN 'Event not found'
    WHEN 'event_deleted' THEN 'Event already deleted'
    WHEN 'conversation_not_found' THEN 'Conversation not found'
    WHEN 'rate_limited' THEN 'Too many requests in a row'
    WHEN 'stale_client_revision' THEN 'Changed by someone else at the same time'
    WHEN 'event_not_editable_race' THEN 'Changed by someone else at the same time'
    WHEN 'event_not_editable_status' THEN 'Event can no longer be edited'
    WHEN 'stripe_charges_disabled' THEN 'Payments not ready'
    WHEN 'payment_collection_unavailable' THEN 'Payments not ready'
    WHEN 'event_currency_required' THEN 'Event currency missing'
    WHEN 'offering_date_past' THEN 'Date already passed'
    WHEN 'city_required' THEN 'Venue city missing'
    WHEN 'paid_ticket_price_required' THEN 'Paid ticket without a price'
    WHEN 'event_space_taken' THEN 'Venue space already taken'
    WHEN 'tax_registration_required' THEN 'Tax registration missing'
    WHEN 'unsafe_link' THEN 'Link refused'
    WHEN 'network_error' THEN 'Connection dropped'
    WHEN 'cash_close_reconcile_mismatch' THEN 'Cash close did not add up'
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_code_label(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.issue_4677_screen_label(p_screen text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_screen
    WHEN 'event_dates_load' THEN 'Event dates'
    WHEN 'event_date_save' THEN 'Saving an event date'
    WHEN 'event_date_cancel' THEN 'Cancelling an event date'
    WHEN 'event_date_cancel_preview' THEN 'Cancelling an event date'
    WHEN 'event_live_edit' THEN 'Editing a live event'
    WHEN 'event_live_edit_refund_and_save' THEN 'Editing a live event'
    WHEN 'experience_live_edit' THEN 'Editing a live experience'
    WHEN 'trip_live_edit' THEN 'Editing a live trip'
    WHEN 'offering_publish' THEN 'Publishing'
    WHEN 'edit_event' THEN 'Editing an event'
    WHEN 'brand_edit' THEN 'Brand settings'
    WHEN 'brand_payments_onboard_start' THEN 'Payment setup'
    WHEN 'brand_payments_onboard_status' THEN 'Payment setup'
    WHEN 'brand_payments_onboard_browser' THEN 'Payment setup'
    WHEN 'brand_stripe_detach' THEN 'Payment setup'
    WHEN 'secure_payment_handoff' THEN 'Payment setup'
    WHEN 'account_edit_profile' THEN 'Profile'
    WHEN 'account_edit_profile_photo' THEN 'Profile'
    WHEN 'team_chat' THEN 'Team chat'
    WHEN 'team_chat_thread' THEN 'Team chat'
    WHEN 'brand_group_thread' THEN 'Brand group chat'
    WHEN 'brand_group_inbox' THEN 'Brand group chat'
    WHEN 'brand_enquiry_thread' THEN 'Enquiries'
    WHEN 'brand_enquiry_list_section' THEN 'Enquiries'
    WHEN 'support_thread_core' THEN 'Help conversation'
    WHEN 'ticket_links' THEN 'Ticket links'
    WHEN 'ticket_link_requests_sheet' THEN 'Ticket links'
    WHEN 'discounts' THEN 'Discounts'
    WHEN 'guest_list' THEN 'Guest list'
    WHEN 'stay_inventory_manager' THEN 'Stay rooms'
    WHEN 'ari_settings_screen' THEN 'Ari settings'
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_screen_label(text) FROM PUBLIC, anon, authenticated;

-- The request title: built from the maps only, never from caller words.
CREATE FUNCTION public.issue_4677_app_error_title(p_screen text, p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN public.issue_4677_screen_label(p_screen) IS NOT NULL AND public.issue_4677_code_label(p_code) IS NOT NULL
      THEN format('From the app: %s (%s)', public.issue_4677_code_label(p_code), public.issue_4677_screen_label(p_screen))
    WHEN public.issue_4677_code_label(p_code) IS NOT NULL
      THEN format('From the app: %s', public.issue_4677_code_label(p_code))
    WHEN public.issue_4677_screen_label(p_screen) IS NOT NULL
      THEN format('From the app: %s showed an error', public.issue_4677_screen_label(p_screen))
    ELSE 'A Host app screen showed an error' END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_app_error_title(text, text) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 4. report_app_error
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.report_app_error(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- No ':' in a token: the fingerprint surface:screen:code reads one way only.
  c_token constant text := '^[a-z0-9][a-z0-9_.-]{0,63}$';
  c_user_hour constant integer := 30;     -- reports per user per hour
  c_user_new_day constant integer := 5;   -- new errors (fingerprint or request) per user per day
  c_error_hour constant integer := 200;   -- reports per error per hour, everyone together
  v_uid uuid := auth.uid();
  v_surface text; v_screen text; v_code text; v_ref text; v_route text; v_version text; v_platform text;
  v_brand uuid; v_fp text; v_n integer; r public.ops_app_error_reports; c public.ops_work_cards;
  v_people record; v_title text; v_today date := public.ops_today(NULL); v_event uuid; v_open boolean;
  v_brand_label text; v_exists boolean; v_opened boolean := false; v_seen integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  -- Host brand members and the team only (an Explorer-only account is not).
  IF NOT (EXISTS (SELECT 1 FROM public.brand_team_members m
                   WHERE m.user_id = v_uid AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL)
          OR COALESCE(public.issue_3720_active_team_member(v_uid), false)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_allowed');
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  -- Required tokens: refused when not a short token.
  v_surface := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'surface') = 'string' THEN p_payload->>'surface' END));
  v_screen  := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'screen')  = 'string' THEN p_payload->>'screen'  END));
  v_code    := lower(btrim(CASE WHEN jsonb_typeof(p_payload->'code')    = 'string' THEN p_payload->>'code'    END));
  IF v_surface IS NULL OR v_surface NOT IN ('host')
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
  v_fp := v_surface || ':' || v_screen || ':' || v_code;

  -- Limits. Each refusal writes nothing.
  SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
   WHERE h.user_id = v_uid AND h.created_at > now() - interval '1 hour';
  IF v_n >= c_user_hour THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;
  SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
   WHERE h.fingerprint = v_fp AND h.created_at > now() - interval '1 hour';
  IF v_n >= c_error_hour THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;
  SELECT * INTO r FROM public.ops_app_error_reports x WHERE x.fingerprint = v_fp;
  v_exists := r.fingerprint IS NOT NULL;
  SELECT (w.status <> 'done' AND w.archived_at IS NULL) INTO v_open FROM public.ops_work_cards w WHERE w.id = r.card_id;
  IF NOT v_exists OR NOT COALESCE(v_open, false) THEN
    -- This report would add a new error or open a request.
    SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
     WHERE h.user_id = v_uid AND h.opened AND h.created_at > now() - interval '1 day';
    IF v_n >= c_user_new_day THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
    END IF;
  END IF;

  INSERT INTO public.ops_app_error_reports (fingerprint, surface, screen, code)
  VALUES (v_fp, v_surface, v_screen, v_code) ON CONFLICT (fingerprint) DO NOTHING;
  v_opened := FOUND;
  SELECT * INTO r FROM public.ops_app_error_reports x WHERE x.fingerprint = v_fp FOR UPDATE;

  -- The request it counts on: the one open card, else a new one.
  v_open := NULL;
  SELECT (w.status <> 'done' AND w.archived_at IS NULL) INTO v_open FROM public.ops_work_cards w WHERE w.id = r.card_id;
  IF NOT COALESCE(v_open, false) THEN
    SELECT * INTO v_people FROM public.issue_4677_request_people();
    IF cardinality(v_people.owners) > 0 AND v_people.watcher_email IS NOT NULL THEN
      v_title := public.issue_4677_app_error_title(v_screen, v_code);
      IF EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.title_key = public.crm_name_key(v_title)
                   AND w.status <> 'done' AND w.archived_at IS NULL AND w.parent_id IS NULL) THEN
        v_title := left(v_title, 140) || ' (ref ' || left(md5(v_fp), 6) || ')';
      END IF;
      INSERT INTO public.ops_work_cards (title, instructions, done_means, status, kind, due_on, due_source, sprint_id, plan,
        created_by, created_via, updated_by, updated_via, auto_key)
      VALUES (v_title,
        'The Host app showed a host an error it could not explain in plain words. The screen, the error code and how often it was seen are in the From the app box on this request. Find the cause, fix it or explain it, and close this request. Reporters are counted on the request; no message text is kept.',
        'The error is fixed or explained, and hosts who wrote in were told.',
        'todo', 'ticket', v_today + 7, 'explicit', public.ops_sprint_ensure(v_today), '[]'::jsonb,
        'system@usemingla.com', 'system', 'system@usemingla.com', 'system',
        'app_error:' || left(md5(v_fp), 24))
      RETURNING * INTO c;
      INSERT INTO public.ops_work_tickets (card_id, ticket_type, product_area, created_from)
      VALUES (c.id, 'bug', 'Host app', 'app_error');
      PERFORM public.ops_people_set(c.id, v_people.owners, ARRAY[v_people.watcher_email], 'system@usemingla.com', NULL);
      IF v_brand IS NOT NULL THEN
        v_brand_label := public.ops_link_label('brand', v_brand);
        IF v_brand_label IS NOT NULL THEN
          INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
          VALUES (c.id, 'brand', v_brand, v_brand_label, 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
        END IF;
      END IF;
      v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(c.id), NULL, c.revision);
      PERFORM public.ops_notify_people(c.id, v_event, v_people.owners || v_people.watcher_email, 'system@usemingla.com',
        format('New request from the app: %s', c.title), 'alert');
      PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', c.id, 'work_card', c.id,
        format('Mingla added ticket T%s: %s', c.number, c.title), jsonb_build_object('app_error', v_fp));
      UPDATE public.ops_app_error_reports SET card_id = c.id,
             -- a new episode after a closed request counts afresh; sightings with no request yet are kept
             seen_count = CASE WHEN r.card_id IS NULL THEN seen_count ELSE 0 END,
             first_seen_at = CASE WHEN r.card_id IS NULL THEN first_seen_at ELSE now() END
       WHERE fingerprint = v_fp;
      r.card_id := c.id;
      v_opened := true;
    END IF;
  END IF;

  UPDATE public.ops_app_error_reports
     SET seen_count = seen_count + 1, last_seen_at = now(),
         last_app_version = COALESCE(v_version, last_app_version), last_platform = COALESCE(v_platform, last_platform)
   WHERE fingerprint = v_fp
  RETURNING seen_count INTO v_seen;
  INSERT INTO public.ops_app_error_hits (fingerprint, user_id, brand_id, reference, route, app_version, platform, card_id, opened)
  VALUES (v_fp, v_uid, v_brand, v_ref, v_route, v_version, v_platform, r.card_id, v_opened);

  -- The team hears again only at 10, 100 and 1,000 sightings, never on every report.
  IF r.card_id IS NOT NULL AND NOT v_opened AND v_seen IN (10, 100, 1000) THEN
    SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = r.card_id;
    IF c.status <> 'done' AND c.archived_at IS NULL THEN
      v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'updated',
        format('Seen %s times in the Host app.', v_seen), NULL, NULL, c.revision, c.revision);
      PERFORM public.ops_notify_people(c.id, v_event, public.ops_card_people(c.id, NULL), 'system@usemingla.com',
        format('Seen %s times: %s', v_seen, c.title), 'alert');
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'request', r.card_id IS NOT NULL);
EXCEPTION WHEN others THEN
  RAISE WARNING 'report_app_error: not recorded (% %)', SQLSTATE, SQLERRM;
  RETURN jsonb_build_object('ok', false, 'reason', 'unavailable');
END;
$$;
REVOKE ALL ON FUNCTION public.report_app_error(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_app_error(jsonb) TO authenticated;
COMMENT ON FUNCTION public.report_app_error(jsonb) IS
  '#4677 part B. A Host brand member or teammate reports an error they saw: {reference, code, screen, route, brand_id, app_version, platform, surface}. Tokens validated (no colon), surface host only; 30 per user per hour, 5 new errors per user per day, 200 per error per hour; non-member brand dropped; fingerprint surface:screen:code opens one Work request (kind ticket, created_from app_error, title from a server-side map) and counts later reports; owners from the settings list; the team is told at opening and at 10, 100 and 1,000 sightings. Never raises; returns {ok, reason?}.';

-- ─────────────────────────────────────────────────────────────────────────
-- 5. The ticket object
-- ─────────────────────────────────────────────────────────────────────────
-- From its latest definition (20281121034420, #4420). #4677: an app_error
-- ticket also carries app_error {surface, screen, code, screen_label,
-- code_label, seen_count, last_seen_at, app_version, platform}; every other
-- ticket is unchanged.
CREATE OR REPLACE FUNCTION public.ops_ticket_json(p_card_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('type', t.ticket_type, 'product_area', t.product_area, 'created_from', t.created_from,
           'reporter_count', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = t.card_id AND l.kind = 'support_conversation'),
           'source_signal_id', t.source_signal_id)
         || CASE WHEN t.created_from = 'app_error' THEN jsonb_build_object('app_error',
              (SELECT jsonb_build_object('surface', r.surface, 'screen', r.screen, 'code', r.code,
                        'screen_label', public.issue_4677_screen_label(r.screen), 'code_label', public.issue_4677_code_label(r.code),
                        'seen_count', r.seen_count,
                        'last_seen_at', r.last_seen_at, 'app_version', r.last_app_version, 'platform', r.last_platform)
                 FROM public.ops_app_error_reports r WHERE r.card_id = t.card_id ORDER BY r.last_seen_at DESC LIMIT 1))
            ELSE '{}'::jsonb END
    FROM public.ops_work_tickets t WHERE t.card_id = p_card_id;
$$;
REVOKE ALL ON FUNCTION public.ops_ticket_json(uuid) FROM PUBLIC, anon, authenticated;
