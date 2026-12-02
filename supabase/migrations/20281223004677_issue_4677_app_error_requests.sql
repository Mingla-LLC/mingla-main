-- #4677 part B (server): an error a Host user sees opens or counts one Work
-- request per screen.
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
-- 3. Grouped by screen (Seth's call after the live demo, #4677):
--    ops_app_error_groups is one row per surface:screen (the group key): the
--    request card it counts on and how often the screen failed.
--    ops_app_error_reports keeps one detail row per fingerprint
--    surface:screen:code (each code seen on that screen, its own count, for
--    diagnosis), and ops_app_error_hits one row per sighting (who, which
--    brand, which host-facing reference, route, version, platform, when: ids
--    and tokens only, never message text). All three RLS on, no policies, no
--    client grants: Admin reads them only through the staff RPCs below.
-- 4. public.report_app_error(p_payload jsonb): SECURITY DEFINER, search_path
--    pinned, EXECUTE for authenticated only, and it acts only for a member of
--    a Host brand (brand_team_members, accepted) or an active teammate (admin
--    or Support staff); anyone else gets {ok:false, reason:'not_allowed'}.
--    Every field is validated and trimmed: the surface is 'host', code and
--    screen are short tokens with no ':' (so surface:screen:code can never be
--    read two ways), and anything else is refused. Limits, each answered
--    {ok:false, reason:'rate_limited'} with nothing written: 30 reports per
--    user per hour; 5 NEW errors per user per day (a report that adds a
--    screen, adds a code to a screen, or opens or reopens a request); 200
--    reports per screen per hour from everyone. A brand the caller is not a
--    member of is dropped.
--    One request per screen: the first report of a screen opens one request
--    card (kind ticket, created_from app_error); every later report of that
--    screen, whatever its code, adds one to the screen's seen count, one to
--    its code's count, and one sighting. A sighting while the screen's
--    request is closed REOPENS that request when it closed 7 days ago or
--    less (the same problem coming back), and opens a fresh request, counted
--    afresh, when it closed more than 7 days ago or was archived (a new
--    episode; the old request keeps its history).
--    Titles never repeat the caller's words: "From the app: " and the
--    screen's plain phrase from a server-side map ("Event dates couldn't
--    load"), else "From the app: A Host app screen showed an error". No
--    "(ref ...)" disambiguator: every known screen has its own phrase; only
--    when an unrelated open card already has the same title (two unknown
--    screens, or a card a person typed) is " (2)", " (3)" ... added, because
--    ops_work_cards_open_title_key allows one open card per title. The owner
--    and watcher are told when the request opens or reopens and when the
--    screen is seen 10, 100 and 1,000 times, never on every report. It
--    never raises to the client: its own failures come back as {ok:false,
--    reason}.
-- 5. ops_ticket_json adds an app_error object (the screen, its plain label,
--    seen count, last version and platform, the latest code, and codes: each
--    code seen on this request with its plain cause and count; no user ids)
--    for app_error tickets only; every other ticket's JSON is unchanged.
-- 6. Live: ops_app_error_signals, one row per screen (group key, request
--    card, seen count, when), written by report_app_error on every accepted
--    report and published on supabase_realtime, so Admin's Support panel and
--    board re-read at once (polling stays the fallback). Its only policy
--    lets Support staff and Work board users (issue_4677_signal_reader) read
--    it; everyone else receives nothing. It holds no user data.
-- 7. issue_4677_app_error_sightings(p_card_id): staff only (Support staff;
--    everyone else 42501). The request's sightings, newest first: who saw it
--    (name), brand, host-facing reference, cause in plain words, version,
--    platform, route, time.
-- 8. issue_4677_request_search(p_query): staff only (Support staff;
--    everyone else 42501). Finds requests by a host-facing reference (any
--    case, whole or start), or by a host's or brand's name, across app error
--    sightings and host conversations; returns the request and, for an app
--    error, the matching sighting.
--
-- Additive. No production data is changed except the one settings row: the
-- app error tables are created here, so no earlier app error rows or cards
-- exist to migrate (created_from 'app_error' first exists in this file).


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
SELECT true, public.issue_4677_default_owner_guess(ARRAY['seth', 'taofeek']), 'migration:20281223004677'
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
-- 3. Reports, grouped by screen
-- ─────────────────────────────────────────────────────────────────────────
-- One row per screen (surface:screen): the request it counts on.
CREATE TABLE public.ops_app_error_groups (
  group_key     text PRIMARY KEY CHECK (char_length(group_key) BETWEEN 3 AND 140),
  surface       text NOT NULL,
  screen        text NOT NULL,
  card_id       uuid REFERENCES public.ops_work_cards(id) ON DELETE SET NULL,
  seen_count    integer NOT NULL DEFAULT 0 CHECK (seen_count >= 0),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_app_version text,
  last_platform text
);
CREATE INDEX ops_app_error_groups_card ON public.ops_app_error_groups (card_id) WHERE card_id IS NOT NULL;
ALTER TABLE public.ops_app_error_groups ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_groups FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_groups TO service_role;
COMMENT ON TABLE public.ops_app_error_groups IS
  '#4677: one row per app screen that showed an error (surface:screen): the one Work request it counts on and how often it was seen. No message text, no user data.';

-- One detail row per code seen on a screen (surface:screen:code), for diagnosis.
CREATE TABLE public.ops_app_error_reports (
  fingerprint   text PRIMARY KEY CHECK (char_length(fingerprint) BETWEEN 5 AND 200),
  -- (tokens carry no ':', so the first two parts are the screen's group key)
  group_key     text GENERATED ALWAYS AS (split_part(fingerprint, ':', 1) || ':' || split_part(fingerprint, ':', 2)) STORED,
  surface       text NOT NULL,
  screen        text NOT NULL,
  code          text NOT NULL,
  card_id       uuid REFERENCES public.ops_work_cards(id) ON DELETE SET NULL,  -- the request this code last counted on
  seen_count    integer NOT NULL DEFAULT 0 CHECK (seen_count >= 0),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_app_version text,
  last_platform text
);
CREATE INDEX ops_app_error_reports_group ON public.ops_app_error_reports (group_key);
CREATE INDEX ops_app_error_reports_card ON public.ops_app_error_reports (card_id) WHERE card_id IS NOT NULL;
ALTER TABLE public.ops_app_error_reports ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_reports TO service_role;
COMMENT ON TABLE public.ops_app_error_reports IS
  '#4677: one detail row per app error code seen on a screen (surface:screen:code) and how often. The request is per screen (ops_app_error_groups). No message text, no user data.';

CREATE TABLE public.ops_app_error_hits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fingerprint  text NOT NULL REFERENCES public.ops_app_error_reports(fingerprint) ON DELETE CASCADE,
  group_key    text GENERATED ALWAYS AS (split_part(fingerprint, ':', 1) || ':' || split_part(fingerprint, ':', 2)) STORED,
  user_id      uuid NOT NULL,
  brand_id     uuid,
  reference    text,
  route        text,
  app_version  text,
  platform     text,
  card_id      uuid,
  opened       boolean NOT NULL DEFAULT false,  -- this report added a screen or a code, or opened or reopened its request
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ops_app_error_hits_user_time ON public.ops_app_error_hits (user_id, created_at DESC);
CREATE INDEX ops_app_error_hits_fingerprint ON public.ops_app_error_hits (fingerprint, created_at DESC);
CREATE INDEX ops_app_error_hits_group ON public.ops_app_error_hits (group_key, created_at DESC);
CREATE INDEX ops_app_error_hits_card ON public.ops_app_error_hits (card_id, created_at DESC) WHERE card_id IS NOT NULL;
CREATE INDEX ops_app_error_hits_reference ON public.ops_app_error_hits (upper(reference)) WHERE reference IS NOT NULL;
ALTER TABLE public.ops_app_error_hits ENABLE ROW LEVEL SECURITY;  -- no policies: functions only
REVOKE ALL ON public.ops_app_error_hits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ops_app_error_hits TO service_role;
COMMENT ON TABLE public.ops_app_error_hits IS
  '#4677: one row per accepted app error report, a sighting (reporter user id, brand id, host-facing reference, route, version, platform, time). Ids and tokens only, never message text. Also the rate-limit windows (per user, new errors per user, per screen).';

-- Plain words for the codes the Host app reports (the cause in a sighting
-- and in the request's code list). Server-side map: an unknown code has no
-- label (NULL), except the families named at the end.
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
    WHEN 'event_dates_unavailable' THEN 'The dates could not be read'
    -- Database and API codes the app passes on as pg_<code>.
    WHEN 'pg_42501' THEN 'Permission refused by the database'
    WHEN 'pg_pgrst301' THEN 'Signed out part way'
    WHEN 'pg_pgrst303' THEN 'Signed out part way'
    WHEN 'pg_pgrst116' THEN 'Not found'
    WHEN 'pg_23505' THEN 'Already exists'
    WHEN 'pg_23503' THEN 'Something it points to is missing'
    WHEN 'pg_23514' THEN 'Refused by a data check'
    WHEN 'pg_22p02' THEN 'A value was in the wrong shape'
    WHEN 'pg_57014' THEN 'Took too long'
    WHEN 'pg_p0001' THEN 'Refused by the server'
    ELSE CASE WHEN p_code LIKE 'pg\_%' THEN 'Database error'
              WHEN p_code LIKE '%\_unavailable' THEN 'Could not be read' END END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_code_label(text) FROM PUBLIC, anon, authenticated;

-- Short names for the screens the Host app reports ("Where" in the request).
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

-- The plain phrase a screen's request is titled by. One phrase per screen,
-- so two screens never share a title.
CREATE FUNCTION public.issue_4677_screen_title(p_screen text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_screen
    WHEN 'event_dates_load' THEN 'Event dates couldn''t load'
    WHEN 'event_date_save' THEN 'An event date couldn''t be saved'
    WHEN 'event_date_cancel' THEN 'An event date couldn''t be cancelled'
    WHEN 'event_date_cancel_preview' THEN 'A date cancellation couldn''t be checked'
    WHEN 'event_live_edit' THEN 'A live event couldn''t be edited'
    WHEN 'event_live_edit_refund_and_save' THEN 'A live event couldn''t be refunded and saved'
    WHEN 'experience_live_edit' THEN 'A live experience couldn''t be edited'
    WHEN 'trip_live_edit' THEN 'A live trip couldn''t be edited'
    WHEN 'offering_publish' THEN 'Publishing failed'
    WHEN 'edit_event' THEN 'An event couldn''t be edited'
    WHEN 'brand_edit' THEN 'Brand settings couldn''t be saved'
    WHEN 'brand_payments_onboard_start' THEN 'Payment setup couldn''t start'
    WHEN 'brand_payments_onboard_status' THEN 'Payment setup status couldn''t load'
    WHEN 'brand_payments_onboard_browser' THEN 'The payment setup page failed'
    WHEN 'brand_stripe_detach' THEN 'Stripe couldn''t be disconnected'
    WHEN 'secure_payment_handoff' THEN 'Secure payment setup couldn''t open'
    WHEN 'account_edit_profile' THEN 'The profile couldn''t be saved'
    WHEN 'account_edit_profile_photo' THEN 'The profile photo couldn''t be saved'
    WHEN 'team_chat' THEN 'Team chat showed an error'
    WHEN 'team_chat_thread' THEN 'A team chat thread showed an error'
    WHEN 'brand_group_thread' THEN 'A brand group chat showed an error'
    WHEN 'brand_group_inbox' THEN 'Brand group chats couldn''t load'
    WHEN 'brand_enquiry_thread' THEN 'An enquiry showed an error'
    WHEN 'brand_enquiry_list_section' THEN 'Enquiries couldn''t load'
    WHEN 'support_thread_core' THEN 'A help conversation showed an error'
    WHEN 'ticket_links' THEN 'Ticket links showed an error'
    WHEN 'ticket_link_requests_sheet' THEN 'Ticket link requests showed an error'
    WHEN 'discounts' THEN 'Discounts showed an error'
    WHEN 'guest_list' THEN 'The guest list showed an error'
    WHEN 'stay_inventory_manager' THEN 'Stay rooms showed an error'
    WHEN 'ari_settings_screen' THEN 'Ari settings showed an error'
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_screen_title(text) FROM PUBLIC, anon, authenticated;

-- The request title: built from the maps only, never from caller words.
CREATE FUNCTION public.issue_4677_app_error_title(p_screen text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 'From the app: ' || COALESCE(public.issue_4677_screen_title(p_screen),
                                      public.issue_4677_screen_label(p_screen) || ' showed an error',
                                      'A Host app screen showed an error')
$$;
REVOKE ALL ON FUNCTION public.issue_4677_app_error_title(text) FROM PUBLIC, anon, authenticated;

-- One open top-level card per title (ops_work_cards_open_title_key): a
-- title another open card already has gets " (2)", " (3)" ... (only two
-- unknown screens, or a card a person typed, can clash). p_card_id is the
-- card itself (reopening never clashes with its own title).
CREATE FUNCTION public.issue_4677_app_error_free_title(p_title text, p_card_id uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v text := p_title; n integer := 1;
BEGIN
  WHILE EXISTS (SELECT 1 FROM public.ops_work_cards w
                 WHERE w.title_key = public.crm_name_key(v) AND w.status <> 'done' AND w.archived_at IS NULL
                   AND w.parent_id IS NULL AND w.id IS DISTINCT FROM p_card_id) AND n < 500 LOOP
    n := n + 1;
    v := left(p_title, 150) || format(' (%s)', n);
  END LOOP;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_app_error_free_title(text, uuid) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 6 (first, report_app_error writes it). Live signal for Admin
-- ─────────────────────────────────────────────────────────────────────────
-- Who may follow app error requests live: Support staff and Work board
-- users, the people who may read the Support panel (ops_4420_ticket_ctx).
-- Callable by authenticated because the read policy runs it as the reader.
CREATE FUNCTION public.issue_4677_signal_reader() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
     AND (COALESCE(public.is_support_staff(auth.uid()), false) OR COALESCE(public.admin_team_can('crm'), false))
$$;
REVOKE ALL ON FUNCTION public.issue_4677_signal_reader() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4677_signal_reader() TO authenticated;

CREATE TABLE public.ops_app_error_signals (
  group_key  text PRIMARY KEY,
  card_id    uuid,
  seen_count integer NOT NULL DEFAULT 0,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ops_app_error_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_app_error_signals FROM PUBLIC, anon, authenticated;
-- Realtime delivers a change only to a reader its policy lets SELECT it.
GRANT SELECT ON public.ops_app_error_signals TO authenticated;
GRANT ALL ON public.ops_app_error_signals TO service_role;
CREATE POLICY ops_app_error_signals_staff_read ON public.ops_app_error_signals
  FOR SELECT TO authenticated USING (public.issue_4677_signal_reader());
COMMENT ON TABLE public.ops_app_error_signals IS
  '#4677: one row per app screen with an error, touched on every accepted report so Admin''s Support panel and board re-read live (supabase_realtime). Support staff and Work board users read it; nobody else. No user data.';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ops_app_error_signals;
  END IF;
END;
$$;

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
  c_user_new_day constant integer := 5;   -- new errors (screen, code or request) per user per day
  c_group_hour constant integer := 200;   -- reports per screen per hour, everyone together
  c_reopen constant interval := interval '7 days';  -- a request closed this recently is reopened
  v_uid uuid := auth.uid();
  v_surface text; v_screen text; v_code text; v_ref text; v_route text; v_version text; v_platform text;
  v_brand uuid; v_group text; v_fp text; v_n integer; g public.ops_app_error_groups; c public.ops_work_cards; n public.ops_work_cards;
  v_people record; v_title text; v_today date := public.ops_today(NULL); v_event uuid; v_state text;
  v_brand_label text; v_code_exists boolean; v_opened boolean := false; v_seen integer; v_owners text[]; v_watchers text[];
  v_before jsonb;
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
  v_group := v_surface || ':' || v_screen;
  v_fp := v_group || ':' || v_code;

  -- Limits. Each refusal writes nothing.
  SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
   WHERE h.user_id = v_uid AND h.created_at > now() - interval '1 hour';
  IF v_n >= c_user_hour THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;
  SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
   WHERE h.group_key = v_group AND h.created_at > now() - interval '1 hour';
  IF v_n >= c_group_hour THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;
  SELECT * INTO g FROM public.ops_app_error_groups x WHERE x.group_key = v_group;
  v_code_exists := EXISTS (SELECT 1 FROM public.ops_app_error_reports x WHERE x.fingerprint = v_fp);
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = g.card_id;
  IF g.group_key IS NULL OR NOT v_code_exists OR c.id IS NULL OR c.status = 'done' OR c.archived_at IS NOT NULL THEN
    -- This report would add a screen or a code, or open or reopen a request.
    SELECT count(*) INTO v_n FROM public.ops_app_error_hits h
     WHERE h.user_id = v_uid AND h.opened AND h.created_at > now() - interval '1 day';
    IF v_n >= c_user_new_day THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
    END IF;
  END IF;

  INSERT INTO public.ops_app_error_groups (group_key, surface, screen)
  VALUES (v_group, v_surface, v_screen) ON CONFLICT (group_key) DO NOTHING;
  v_opened := FOUND;
  SELECT * INTO g FROM public.ops_app_error_groups x WHERE x.group_key = v_group FOR UPDATE;
  INSERT INTO public.ops_app_error_reports (fingerprint, surface, screen, code)
  VALUES (v_fp, v_surface, v_screen, v_code) ON CONFLICT (fingerprint) DO NOTHING;
  v_opened := v_opened OR FOUND;

  -- The screen's request: open (count on it), closed 7 days ago or less
  -- (reopen it), else (none yet, archived, closed longer ago) a fresh one.
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = g.card_id FOR UPDATE;
  v_state := CASE WHEN c.id IS NULL OR c.archived_at IS NOT NULL THEN 'new'
                  WHEN c.status <> 'done' THEN 'open'
                  WHEN c.closed_at > now() - c_reopen THEN 'reopen'
                  ELSE 'new' END;

  IF v_state = 'reopen' THEN
    -- Its people, when an open card may still have them (#4571: 1 to 10
    -- owners, 1 to 10 watchers who are not owners, all on the team); else
    -- the default request people.
    v_owners := ARRAY(SELECT public.ops_team_email(e) FROM unnest(public.ops_card_people(c.id, 'owner')) e WHERE public.ops_team_email(e) IS NOT NULL);
    v_watchers := ARRAY(SELECT public.ops_team_email(e) FROM unnest(public.ops_card_people(c.id, 'watcher')) e
                         WHERE public.ops_team_email(e) IS NOT NULL AND NOT (public.ops_team_email(e) = ANY (v_owners)));
    IF cardinality(v_owners) NOT BETWEEN 1 AND 10 OR cardinality(v_watchers) NOT BETWEEN 1 AND 10 THEN
      SELECT * INTO v_people FROM public.issue_4677_request_people();
      v_owners := v_people.owners;
      v_watchers := CASE WHEN v_people.watcher_email IS NULL THEN ARRAY[]::text[] ELSE ARRAY[v_people.watcher_email] END;
    END IF;
    IF cardinality(v_owners) > 0 AND cardinality(v_watchers) > 0 THEN
      v_before := public.ops_card_snapshot(c.id);
      IF v_owners IS DISTINCT FROM public.ops_card_people(c.id, 'owner') OR v_watchers IS DISTINCT FROM public.ops_card_people(c.id, 'watcher') THEN
        PERFORM public.ops_people_set(c.id, v_owners, v_watchers, 'system@usemingla.com', NULL);
      END IF;
      UPDATE public.ops_work_cards w
         SET title = public.issue_4677_app_error_free_title(w.title, w.id),
             status = 'todo', close_kind = NULL, close_reason = NULL, closed_at = NULL, closed_by = NULL, closed_via = NULL,
             started_at = NULL, working_by = NULL, working_via = NULL, working_chat = NULL, working_seen_at = NULL, proof = '[]'::jsonb,
             due_on = GREATEST(w.due_on, v_today + 7), sprint_id = public.ops_sprint_ensure(v_today),
             revision = w.revision + 1, updated_by = 'system@usemingla.com', updated_via = 'system', updated_at = now()
       WHERE w.id = c.id RETURNING w.* INTO n;
      v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'reopened',
        'Seen again in the Host app less than 7 days after it was closed, so Mingla reopened it.',
        v_before, public.ops_card_snapshot(c.id), c.revision, n.revision);
      PERFORM public.ops_notify_people(c.id, v_event, v_owners || v_watchers, 'system@usemingla.com',
        format('Seen again, reopened: %s', n.title), 'alert');
      PERFORM public.ops_log_write('system@usemingla.com', 'system', 'reopened', 'info', c.id, 'work_card', c.id,
        format('Mingla reopened ticket T%s: %s', n.number, n.title), jsonb_build_object('app_error', v_group));
      v_opened := true;
    ELSE
      -- Nobody to own it now: the episode ends here, listed unowned until an owner is back.
      UPDATE public.ops_app_error_groups SET card_id = NULL WHERE group_key = v_group;
      g.card_id := NULL;
    END IF;
  ELSIF v_state = 'new' THEN
    SELECT * INTO v_people FROM public.issue_4677_request_people();
    IF cardinality(v_people.owners) > 0 AND v_people.watcher_email IS NOT NULL THEN
      v_title := public.issue_4677_app_error_free_title(public.issue_4677_app_error_title(v_screen));
      INSERT INTO public.ops_work_cards (title, instructions, done_means, status, kind, due_on, due_source, sprint_id, plan,
        created_by, created_via, updated_by, updated_via, auto_key)
      VALUES (v_title,
        'The Host app showed hosts an error on this screen that it could not explain in plain words. The screen, each error code with its count, and every sighting (who, brand, the reference the host was shown, version, time) are on this request in Work, Support. Find the cause, fix it or explain it, and close this request. No message text is kept.',
        'The error is fixed or explained, and hosts who wrote in were told.',
        'todo', 'ticket', v_today + 7, 'explicit', public.ops_sprint_ensure(v_today), '[]'::jsonb,
        'system@usemingla.com', 'system', 'system@usemingla.com', 'system',
        'app_error:' || left(md5(v_group), 24))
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
        format('Mingla added ticket T%s: %s', c.number, c.title), jsonb_build_object('app_error', v_group));
      UPDATE public.ops_app_error_groups SET card_id = c.id,
             -- a new episode after an old request counts afresh; sightings with no request yet are kept
             seen_count = CASE WHEN g.card_id IS NULL THEN seen_count ELSE 0 END,
             first_seen_at = CASE WHEN g.card_id IS NULL THEN first_seen_at ELSE now() END
       WHERE group_key = v_group;
      g.card_id := c.id;
      v_opened := true;
    ELSIF g.card_id IS NOT NULL THEN
      -- Nobody to own a fresh one: listed unowned until an owner is back.
      UPDATE public.ops_app_error_groups SET card_id = NULL, seen_count = 0, first_seen_at = now() WHERE group_key = v_group;
      g.card_id := NULL;
    END IF;
  END IF;

  UPDATE public.ops_app_error_groups
     SET seen_count = seen_count + 1, last_seen_at = now(),
         last_app_version = COALESCE(v_version, last_app_version), last_platform = COALESCE(v_platform, last_platform)
   WHERE group_key = v_group
  RETURNING seen_count INTO v_seen;
  UPDATE public.ops_app_error_reports
     SET seen_count = seen_count + 1, last_seen_at = now(), card_id = g.card_id,
         last_app_version = COALESCE(v_version, last_app_version), last_platform = COALESCE(v_platform, last_platform)
   WHERE fingerprint = v_fp;
  INSERT INTO public.ops_app_error_hits (fingerprint, user_id, brand_id, reference, route, app_version, platform, card_id, opened)
  VALUES (v_fp, v_uid, v_brand, v_ref, v_route, v_version, v_platform, g.card_id, v_opened);
  -- Admin follows this row live (section 6).
  INSERT INTO public.ops_app_error_signals (group_key, card_id, seen_count, changed_at)
  VALUES (v_group, g.card_id, v_seen, now())
  ON CONFLICT (group_key) DO UPDATE SET card_id = EXCLUDED.card_id, seen_count = EXCLUDED.seen_count, changed_at = EXCLUDED.changed_at;

  -- The team hears again only at 10, 100 and 1,000 sightings of the screen, never on every report.
  IF g.card_id IS NOT NULL AND v_state = 'open' AND v_seen IN (10, 100, 1000) THEN
    SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = g.card_id;
    IF c.status <> 'done' AND c.archived_at IS NULL THEN
      v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'updated',
        format('Seen %s times in the Host app.', v_seen), NULL, NULL, c.revision, c.revision);
      PERFORM public.ops_notify_people(c.id, v_event, public.ops_card_people(c.id, NULL), 'system@usemingla.com',
        format('Seen %s times: %s', v_seen, c.title), 'alert');
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'request', g.card_id IS NOT NULL);
EXCEPTION WHEN others THEN
  RAISE WARNING 'report_app_error: not recorded (% %)', SQLSTATE, SQLERRM;
  RETURN jsonb_build_object('ok', false, 'reason', 'unavailable');
END;
$$;
REVOKE ALL ON FUNCTION public.report_app_error(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_app_error(jsonb) TO authenticated;
COMMENT ON FUNCTION public.report_app_error(jsonb) IS
  '#4677 part B. A Host brand member or teammate reports an error they saw: {reference, code, screen, route, brand_id, app_version, platform, surface}. Tokens validated (no colon), surface host only; 30 per user per hour, 5 new errors (screen, code or request) per user per day, 200 per screen per hour; non-member brand dropped. One Work request per screen (surface:screen; kind ticket, created_from app_error, title from a server-side map, no ref suffix): every code on that screen counts on it; a closed request is reopened when it closed 7 days ago or less, else a fresh one opens. Owners from the settings list; the team is told at opening or reopening and at 10, 100 and 1,000 sightings. Touches ops_app_error_signals for Admin realtime. Never raises; returns {ok, reason?}.';

-- ─────────────────────────────────────────────────────────────────────────
-- 5. The ticket object
-- ─────────────────────────────────────────────────────────────────────────
-- From its latest definition (20281121034420, #4420). #4677: an app_error
-- ticket also carries app_error {surface, screen, screen_label, seen_count,
-- last_seen_at, app_version, platform, code and code_label (the latest),
-- codes [{code, code_label, seen_count, last_seen_at}] (each code seen on
-- this request, newest first)}; every other ticket is unchanged. The counts
-- are the screen's while this is its request; an older request (the screen
-- has a newer one) counts its own sightings.
CREATE OR REPLACE FUNCTION public.ops_ticket_json(p_card_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('type', t.ticket_type, 'product_area', t.product_area, 'created_from', t.created_from,
           'reporter_count', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = t.card_id AND l.kind = 'support_conversation'),
           'source_signal_id', t.source_signal_id)
         || CASE WHEN t.created_from = 'app_error' THEN jsonb_build_object('app_error', (
              SELECT jsonb_build_object('surface', z.surface, 'screen', z.screen,
                       'screen_label', public.issue_4677_screen_label(z.screen),
                       'code', z.code, 'code_label', public.issue_4677_code_label(z.code),
                       'seen_count', z.seen_count, 'last_seen_at', z.last_seen_at, 'app_version', z.app_version, 'platform', z.platform,
                       'codes', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', k.code, 'code_label', public.issue_4677_code_label(k.code),
                                                   'seen_count', k.n, 'last_seen_at', k.last_at) ORDER BY k.last_at DESC, k.last_id DESC NULLS LAST, k.code)
                                            FROM (SELECT r.code, count(h.id)::integer AS n, COALESCE(max(h.created_at), r.last_seen_at) AS last_at, max(h.id) AS last_id
                                                    FROM public.ops_app_error_reports r
                                                    LEFT JOIN public.ops_app_error_hits h ON h.fingerprint = r.fingerprint AND h.card_id = t.card_id
                                                   WHERE r.group_key = z.group_key
                                                     AND (r.card_id = t.card_id OR EXISTS (SELECT 1 FROM public.ops_app_error_hits h2
                                                                                            WHERE h2.fingerprint = r.fingerprint AND h2.card_id = t.card_id))
                                                   GROUP BY r.code, r.last_seen_at) k), '[]'::jsonb))
                FROM (SELECT g.group_key, g.surface, g.screen,
                             CASE WHEN g.card_id = t.card_id THEN g.seen_count
                                  ELSE (SELECT count(*)::integer FROM public.ops_app_error_hits h WHERE h.card_id = t.card_id) END AS seen_count,
                             CASE WHEN g.card_id = t.card_id THEN g.last_seen_at
                                  ELSE (SELECT max(h.created_at) FROM public.ops_app_error_hits h WHERE h.card_id = t.card_id) END AS last_seen_at,
                             CASE WHEN g.card_id = t.card_id THEN g.last_app_version
                                  ELSE (SELECT h.app_version FROM public.ops_app_error_hits h WHERE h.card_id = t.card_id AND h.app_version IS NOT NULL ORDER BY h.id DESC LIMIT 1) END AS app_version,
                             CASE WHEN g.card_id = t.card_id THEN g.last_platform
                                  ELSE (SELECT h.platform FROM public.ops_app_error_hits h WHERE h.card_id = t.card_id AND h.platform IS NOT NULL ORDER BY h.id DESC LIMIT 1) END AS platform,
                             COALESCE((SELECT r.code FROM public.ops_app_error_hits h JOIN public.ops_app_error_reports r ON r.fingerprint = h.fingerprint
                                        WHERE h.card_id = t.card_id ORDER BY h.id DESC LIMIT 1),
                                      (SELECT r.code FROM public.ops_app_error_reports r
                                        WHERE r.group_key = g.group_key ORDER BY (r.card_id = t.card_id) DESC NULLS LAST, r.last_seen_at DESC, r.code LIMIT 1)) AS code
                        FROM public.ops_app_error_groups g
                       WHERE g.card_id = t.card_id
                          OR g.group_key = (SELECT h.group_key FROM public.ops_app_error_hits h WHERE h.card_id = t.card_id ORDER BY h.id DESC LIMIT 1)
                       ORDER BY (g.card_id = t.card_id) DESC NULLS LAST LIMIT 1) z))
            ELSE '{}'::jsonb END
    FROM public.ops_work_tickets t WHERE t.card_id = p_card_id;
$$;
REVOKE ALL ON FUNCTION public.ops_ticket_json(uuid) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 7. Sightings (staff only)
-- ─────────────────────────────────────────────────────────────────────────
-- Who saw a request's error, newest first (at most 200): the person's name
-- (their profile name; a teammate is marked), their brand, the reference
-- the host was shown, the cause in plain words, version, platform, route,
-- time. Support staff only (is_support_staff: Support staff and admins);
-- a Work-board-only teammate, a host and anyone else are refused (42501).
CREATE FUNCTION public.issue_4677_app_error_sightings(p_card_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_rows jsonb; v_total integer;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_support_staff(auth.uid()), false) THEN
    RAISE EXCEPTION 'forbidden: Only Support staff can see who saw an app error.' USING ERRCODE = '42501';
  END IF;
  IF p_card_id IS NULL THEN
    RAISE EXCEPTION 'invalid_query: Name the request.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*)::integer INTO v_total FROM public.ops_app_error_hits h WHERE h.card_id = p_card_id;
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.created_at DESC, x.id DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT h.id, h.created_at, jsonb_build_object(
             'id', h.id, 'at', h.created_at, 'reference', h.reference,
             'code', r.code, 'cause', COALESCE(public.issue_4677_code_label(r.code), 'An error with no plain name yet'),
             'screen', r.screen, 'screen_label', public.issue_4677_screen_label(r.screen),
             'person_name', COALESCE(NULLIF(btrim(pr.display_name), ''), CASE WHEN tm THEN 'A teammate' ELSE 'A host' END),
             'person_kind', CASE WHEN tm THEN 'team' ELSE 'host' END,
             'brand_id', h.brand_id, 'brand_name', CASE WHEN h.brand_id IS NOT NULL THEN public.ops_link_label('brand', h.brand_id) END,
             'app_version', h.app_version, 'platform', h.platform, 'route', h.route) AS j
      FROM public.ops_app_error_hits h
      JOIN public.ops_app_error_reports r ON r.fingerprint = h.fingerprint
      LEFT JOIN public.profiles pr ON pr.id = h.user_id
      CROSS JOIN LATERAL (SELECT COALESCE(public.issue_3720_active_team_member(h.user_id), false) AS tm) k(tm)
     WHERE h.card_id = p_card_id
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT 200) x;
  RETURN jsonb_build_object('card_id', p_card_id, 'total', v_total, 'rows', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_app_error_sightings(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4677_app_error_sightings(uuid) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_app_error_sightings(uuid) IS
  '#4677: an app error request''s sightings, newest first (name, brand, host-facing reference, cause, version, platform, route, time). Support staff only; anyone else 42501.';

-- ─────────────────────────────────────────────────────────────────────────
-- 8. Search (staff only)
-- ─────────────────────────────────────────────────────────────────────────
-- p_query: a host-facing reference (any case; the whole reference, or its
-- start when 4 or more characters), or part of a host's or brand's name.
-- Looks through app error sightings (the last 180 days for names) and the
-- host conversations of requests. One row per request (open or closed, not
-- archived), best match first (reference, host, brand), newest next, at
-- most 20; an app error row names its matching sighting. Support staff
-- only; anyone else 42501.
CREATE FUNCTION public.issue_4677_request_search(p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_q text := btrim(COALESCE(p_query, '')); v_ref text; v_like text; v_rows jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_support_staff(auth.uid()), false) THEN
    RAISE EXCEPTION 'forbidden: Only Support staff can search requests.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_q) < 2 OR char_length(v_q) > 80 THEN
    RAISE EXCEPTION 'invalid_query: Type 2 to 80 characters.' USING ERRCODE = '22023';
  END IF;
  v_ref := CASE WHEN v_q ~ '^[A-Za-z0-9_-]{2,64}$' THEN upper(v_q) END;
  v_like := '%' || replace(replace(replace(lower(v_q), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  WITH m AS (
    -- References, exact first.
    SELECT h.card_id, h.id AS sighting_id, h.created_at AS at, 'reference'::text AS match, h.reference AS matched,
           CASE WHEN upper(h.reference) = v_ref THEN 1 ELSE 2 END AS rank
      FROM public.ops_app_error_hits h
     WHERE v_ref IS NOT NULL AND h.card_id IS NOT NULL AND h.reference IS NOT NULL
       AND (upper(h.reference) = v_ref OR (char_length(v_ref) >= 4 AND upper(h.reference) LIKE replace(v_ref, '_', '\_') || '%'))
    UNION ALL
    -- Who saw it, and their brand.
    SELECT h.card_id, h.id, h.created_at,
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN 'host' ELSE 'brand' END,
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN pr.display_name ELSE b.name END,
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN 3 ELSE 4 END
      FROM public.ops_app_error_hits h
      LEFT JOIN public.profiles pr ON pr.id = h.user_id
      LEFT JOIN public.brands b ON b.id = h.brand_id AND b.deleted_at IS NULL
     WHERE h.card_id IS NOT NULL AND h.created_at > now() - interval '180 days'
       AND (lower(COALESCE(pr.display_name, '')) LIKE v_like OR lower(COALESCE(b.name, '')) LIKE v_like)
    UNION ALL
    -- A host conversation's host and brand.
    SELECT l.card_id, NULL::bigint, COALESCE(st.last_message_at, st.created_at),
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN 'host' ELSE 'brand' END,
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN pr.display_name ELSE b.name END,
           CASE WHEN lower(COALESCE(pr.display_name, '')) LIKE v_like THEN 3 ELSE 4 END
      FROM public.ops_work_links l
      JOIN public.support_tickets st ON st.id = l.target_id
      LEFT JOIN public.profiles pr ON pr.id = st.requester_user_id
      LEFT JOIN public.brands b ON b.id = st.brand_id AND b.deleted_at IS NULL
     WHERE l.kind = 'support_conversation'
       AND (lower(COALESCE(pr.display_name, '')) LIKE v_like OR lower(COALESCE(b.name, '')) LIKE v_like)
  ), best AS (
    SELECT DISTINCT ON (m.card_id) m.* FROM m ORDER BY m.card_id, m.rank, m.at DESC, m.sighting_id DESC NULLS LAST
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'card_id', w.id, 'number', w.number, 'title', w.title, 'status', w.status, 'closed', w.status = 'done',
           'source', CASE WHEN t.created_from = 'app_error' THEN 'app' ELSE 'conversation' END,
           'match', b2.match, 'matched', b2.matched, 'sighting_id', b2.sighting_id, 'at', b2.at)
           ORDER BY b2.rank, b2.at DESC, w.number DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT * FROM best ORDER BY rank, at DESC LIMIT 20) b2
    JOIN public.ops_work_cards w ON w.id = b2.card_id
    JOIN public.ops_work_tickets t ON t.card_id = w.id
   WHERE w.kind = 'ticket' AND w.archived_at IS NULL AND w.parent_id IS NULL;
  RETURN jsonb_build_object('query', v_q, 'rows', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_search(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4677_request_search(text) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_request_search(text) IS
  '#4677: find a Support request by a host-facing app error reference (any case, whole or start) or a host''s or brand''s name; one row per request with the matching sighting. Support staff only; anyone else 42501.';
