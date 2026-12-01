-- #4677 part E (server): support lives in Work.
--
-- A request is one object: a Work card of kind 'ticket' with its linked
-- support conversation(s) (support_tickets). Requests are created, worked,
-- closed and notified in Work.
--
-- 1. issue_4677_request_for_conversation(support ticket, notify): create or
--    attach. Returns the open request card linked to that conversation, or
--    opens one (owners: every listed request owner on the team, Seth and
--    Taofeek, plus the conversation's assignee; watcher: the conversation's
--    creator when not an owner, else the first other active teammate,
--    through issue_4677_request_people; one open request per conversation
--    through the open auto_key index). When no owner can be found (an open
--    card must have an owner and a watcher, #4571
--    ops-card-owners-and-watchers, checked at commit, so making one anyway
--    would fail the host's whole write) no card is made, the skip is logged,
--    and the conversation is still listed in the Support panel's Open filter
--    as a request with no owner yet (section 4), so it is never dropped. Card titles and instructions never carry customer text (the
--    card is read by every Work board user); the host's words stay in the
--    conversation, read by Support staff only.
-- 2. A host-created conversation (support_tickets origin 'customer', from
--    issue_4382_create_customer_ticket and the website request path) opens
--    or attaches its request automatically (AFTER INSERT trigger).
-- 3. A host message on a support conversation (not internal, sender not
--    Support staff) resets the quiet timer of every open request it is
--    linked to (updated_at), records it on the card, and raises a Work
--    notification for the owners and watchers (Admin-only 'alert' notice:
--    team_mentions, no push). A conversation with no open request gets one.
--    The first message of a conversation made in the same transaction is
--    not announced twice. Both triggers never fail the host's write: their
--    own errors are caught and logged.
-- 4. issue_4677_requests(p_filter): the Work Support panel. Filters open,
--    us (waiting on us), mine, app, closed. Every admin and Support staff
--    member (ops_4420_ticket_ctx: Support staff or Work board users) reads
--    the rows; host names and the last message are returned to Support staff
--    only. Anyone else is refused. Each row's source is app (the app opened
--    it), host (a host wrote in), staff (Mingla wrote to a host: Message a
--    host) or internal. An open conversation that never had a request, or an
--    app error that never got one (only when no request owner was on the
--    team), is listed in Open and Waiting on us as a row with no card
--    (unowned), so nothing is hidden. It also returns default_owners (the
--    listed request owners who are active on the team now, so the panel can
--    warn when fewer than two would own a new request) and
--    can_set_default_owners (an admin, in person).
-- 5. issue_4677_request_create(p_request, p_request_key): New request,
--    "Message a host": one transaction that opens the host conversation
--    through issue_4382_create_staff_ticket (visibility person or brand) and
--    the request card through ops_ticket_create linked to it. Support staff,
--    in person. "Internal only" keeps using ops_ticket_create directly.
-- 5b. issue_4677_default_owners_set(p_emails): an admin, in person, sets
--    who owns new requests (ops_request_settings.owner_emails): 1 to 10
--    active teammates, logged. Nobody else, and no agent key, can.
-- 6. Data: every open support conversation with no open request gets one
--    (idempotent: run twice, it adds nothing). This moves the open
--    "Internal only" staff conversations (#1026 to #1030 in production) and
--    any open host conversation onto Work before the Support inbox is
--    retired. No notification is sent for the backfill.
--
-- issue_4382_create_staff_ticket is kept (Message a host uses it with
-- visibility person or brand); Admin no longer offers its Internal only
-- path. Nothing is dropped; no existing function body is replaced.

-- ─────────────────────────────────────────────────────────────────────────
-- 1. Create or attach
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.issue_4677_topic_label(p_topic text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_topic
    WHEN 'payouts' THEN 'Payouts' WHEN 'tickets_checkin' THEN 'Tickets and check-in' WHEN 'events' THEN 'Events'
    WHEN 'venue' THEN 'Venue' WHEN 'website_change' THEN 'Website change' WHEN 'broken' THEN 'Something is broken'
    WHEN 'bookings_payments' THEN 'Bookings and payments' WHEN 'idea' THEN 'An idea' WHEN 'confusing' THEN 'Something is confusing'
    WHEN 'account' THEN 'Account' ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_topic_label(text) FROM PUBLIC, anon, authenticated;

-- The request title for a conversation: the brand and number, never the
-- host's words (an internal staff conversation keeps its staff subject).
CREATE FUNCTION public.issue_4677_conversation_title(p_support_ticket_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT left(btrim(CASE
    WHEN st.visibility = 'internal' THEN format('Internal: %s (Conversation %s)', left(public.ops_one_line(st.subject), 110), st.ticket_number)
    ELSE format('%s request%s (Conversation %s)',
      CASE WHEN st.requester_segment = 'explorer' THEN 'Explorer' ELSE 'Host' END,
      CASE WHEN st.brand_id IS NOT NULL AND public.ops_link_label('brand', st.brand_id) IS NOT NULL
           THEN ' from ' || left(public.ops_link_label('brand', st.brand_id), 80) ELSE '' END, st.ticket_number) END), 160)
    FROM public.support_tickets st WHERE st.id = p_support_ticket_id
$$;
REVOKE ALL ON FUNCTION public.issue_4677_conversation_title(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.issue_4677_request_for_conversation(p_support_ticket_id uuid, p_notify boolean DEFAULT true) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  st public.support_tickets; c public.ops_work_cards; v_card uuid; v_people record; v_owners text[]; v_watcher text;
  v_internal boolean; v_brand text; v_title text; v_area text; v_assignee text; v_creator text; v_event uuid;
  v_today date := public.ops_today(NULL);
BEGIN
  SELECT * INTO st FROM public.support_tickets x WHERE x.id = p_support_ticket_id;
  IF st.id IS NULL THEN RETURN NULL; END IF;
  SELECT w.id INTO v_card FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
   WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket'
     AND w.status <> 'done' AND w.archived_at IS NULL
   ORDER BY w.created_at LIMIT 1;
  IF v_card IS NOT NULL THEN RETURN v_card; END IF;

  v_internal := st.visibility = 'internal';
  IF st.assigned_staff_id IS NOT NULL THEN
    SELECT public.ops_team_email(u.email) INTO v_assignee FROM auth.users u WHERE u.id = st.assigned_staff_id;
  END IF;
  IF st.created_by IS NOT NULL THEN
    SELECT public.ops_team_email(u.email) INTO v_creator FROM auth.users u WHERE u.id = st.created_by;
  END IF;
  SELECT * INTO v_people FROM public.issue_4677_request_people(v_assignee, ARRAY[v_creator]::text[]);
  v_owners := v_people.owners;
  v_watcher := v_people.watcher_email;
  IF cardinality(v_owners) = 0 OR v_watcher IS NULL OR v_watcher = ANY (v_owners) THEN
    -- No listed owner on the team (or nobody to watch): the panel lists it as unowned (section 4).
    PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', NULL, NULL, NULL,
      format('Conversation %s waits in Support with no owner: none of the request owners is on the team.', st.ticket_number), '{}'::jsonb);
    RETURN NULL;
  END IF;

  IF st.brand_id IS NOT NULL THEN v_brand := public.ops_link_label('brand', st.brand_id); END IF;
  v_title := public.issue_4677_conversation_title(st.id);
  v_area := left(COALESCE(NULLIF(btrim(st.product_area), ''), public.issue_4677_topic_label(st.topic), 'Support'), 120);

  INSERT INTO public.ops_work_cards (title, instructions, done_means, status, kind, due_on, due_source, sprint_id, plan,
    created_by, created_via, updated_by, updated_via, auto_key)
  VALUES (v_title,
    CASE WHEN v_internal
      THEN format('Moved from the Support inbox (Conversation %s, internal only). Read the team notes in Work, Support, do the work and close this request.', st.ticket_number)
      ELSE format('A %s wrote to Mingla (Conversation %s). Read and reply in Work, Support, and close this request when it is sorted.',
        CASE WHEN st.requester_segment = 'explorer' THEN 'guest' ELSE 'host' END, st.ticket_number) END,
    'Answered or done, and the host told when they wrote in.',
    'todo', 'ticket', v_today + 7, 'explicit', public.ops_sprint_ensure(v_today), '[]'::jsonb,
    'system@usemingla.com', 'system', 'system@usemingla.com', 'system', 'support_request:' || st.id::text)
  RETURNING * INTO c;
  INSERT INTO public.ops_work_tickets (card_id, ticket_type, product_area, created_from)
  VALUES (c.id, CASE WHEN v_internal THEN 'task' ELSE 'question' END, v_area, 'conversation');
  PERFORM public.ops_people_set(c.id, v_owners, ARRAY[v_watcher], 'system@usemingla.com', NULL);
  INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
  VALUES (c.id, 'support_conversation', st.id, 'Conversation ' || st.ticket_number, 'system@usemingla.com', NULL)
  ON CONFLICT DO NOTHING;
  IF v_brand IS NOT NULL THEN
    INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via)
    VALUES (c.id, 'brand', st.brand_id, v_brand, 'system@usemingla.com', NULL) ON CONFLICT DO NOTHING;
  END IF;
  v_event := public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'added', NULL, NULL, public.ops_card_snapshot(c.id), NULL, c.revision);
  IF p_notify THEN
    PERFORM public.ops_notify_people(c.id, v_event, v_owners || v_watcher, 'system@usemingla.com',
      format('New request: %s', c.title), 'alert');
  END IF;
  PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', c.id, 'work_card', c.id,
    format('Mingla added ticket T%s: %s', c.number, c.title), jsonb_build_object('support_ticket_id', st.id));
  RETURN c.id;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_for_conversation(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 2. Host-created conversations open their request
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.issue_4677_support_ticket_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  BEGIN
    PERFORM public.issue_4677_request_for_conversation(NEW.id, true);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'issue_4677: no request made for support ticket % (% %)', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_support_ticket_request() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_support_ticket_request AFTER INSERT ON public.support_tickets
  FOR EACH ROW WHEN (NEW.origin = 'customer') EXECUTE FUNCTION public.issue_4677_support_ticket_request();

-- ─────────────────────────────────────────────────────────────────────────
-- 3. A host reply resets the quiet timer and tells the team
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.issue_4677_host_reply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE st public.support_tickets; w public.ops_work_cards; v_event uuid; v_who text; v_n integer := 0;
BEGIN
  SELECT * INTO st FROM public.support_tickets x WHERE x.conversation_id = NEW.conversation_id;
  IF st.id IS NULL THEN RETURN NULL; END IF;  -- not a support conversation: nothing to do
  IF NEW.sender_id IS NULL OR COALESCE(public.is_support_staff(NEW.sender_id), false) THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.issue_4677_request_for_conversation(st.id, true);
    v_who := COALESCE(NULLIF(btrim((SELECT pr.display_name FROM public.profiles pr WHERE pr.id = NEW.sender_id)), ''), 'The host');
    FOR w IN SELECT x.* FROM public.ops_work_links l JOIN public.ops_work_cards x ON x.id = l.card_id
              WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND x.kind = 'ticket'
                AND x.status <> 'done' AND x.archived_at IS NULL
                AND x.created_at < now()  -- made in this transaction: its "New request" notice already went
              FOR UPDATE OF x LOOP
      UPDATE public.ops_work_cards SET updated_at = now() WHERE id = w.id;
      v_event := public.ops_card_event(w.id, 'system@usemingla.com', 'system', 'updated',
        format('%s replied in Conversation %s.', left(v_who, 80), st.ticket_number), NULL, NULL, w.revision, w.revision);
      PERFORM public.ops_notify_people(w.id, v_event, public.ops_card_people(w.id, NULL), 'system@usemingla.com',
        format('%s replied: %s', left(v_who, 80), w.title), 'alert');
      v_n := v_n + 1;
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'issue_4677: host reply not recorded on Work for support ticket % (% %)', st.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_host_reply() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_host_reply AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.is_internal IS NOT TRUE AND NEW.sender_id IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public.issue_4677_host_reply();

-- ─────────────────────────────────────────────────────────────────────────
-- 4. The Support panel
-- ─────────────────────────────────────────────────────────────────────────
-- One row per request (top-level ticket card) with what the panel shows,
-- plus one unowned row (no card) per open conversation that never had a
-- request and per app error that never got one (no owner could be found). Internal: the caller decides who may see host names and message
-- text.
CREATE FUNCTION public.issue_4677_request_rows(p_actor text, p_support boolean, p_closed boolean)
RETURNS TABLE (card_id uuid, number bigint, title text, status text, column_name text, created_at timestamptz, updated_at timestamptz,
  closed_at timestamptz, revision bigint, source text, waiting text, mine boolean, seen_count integer, support_ticket_id uuid,
  ticket_number bigint, conv_status text, host_user_id uuid, brand_id uuid, conversation_count integer,
  last_at timestamptz, last_text text, last_kind text, unowned boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id, w.number, w.title, w.status, s.name, w.created_at, w.updated_at, w.closed_at, w.revision,
         CASE WHEN t.created_from = 'app_error' THEN 'app'
              WHEN st.id IS NOT NULL AND st.visibility <> 'internal' AND st.origin = 'staff' THEN 'staff'
              WHEN st.id IS NOT NULL AND st.visibility <> 'internal' THEN 'host' ELSE 'internal' END,
         CASE WHEN w.status = 'done' THEN 'closed'
              WHEN st.id IS NULL OR st.visibility = 'internal' THEN 'us'
              WHEN st.status IN ('pending','resolved') OR st.last_sender_kind = 'staff' THEN 'host'
              ELSE 'us' END,
         EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = p_actor),
         (SELECT r.seen_count FROM public.ops_app_error_reports r WHERE r.card_id = w.id ORDER BY r.last_seen_at DESC LIMIT 1),
         st.id, st.ticket_number, st.status, st.requester_user_id,
         COALESCE(st.brand_id, (SELECT l.target_id FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'brand' ORDER BY l.added_at LIMIT 1)),
         (SELECT count(*)::integer FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'support_conversation'),
         m.created_at, left(m.content, 240),
         CASE WHEN m.id IS NULL THEN NULL WHEN m.is_internal THEN 'note'
              WHEN m.sender_id = st.requester_user_id OR NOT COALESCE(public.is_support_staff(m.sender_id), false) THEN 'host' ELSE 'team' END,
         false
    FROM public.ops_work_cards w
    JOIN public.ops_work_tickets t ON t.card_id = w.id
    LEFT JOIN public.ops_work_statuses s ON s.id = w.status_id
    LEFT JOIN LATERAL (SELECT x.* FROM public.ops_work_links l JOIN public.support_tickets x ON x.id = l.target_id
                        WHERE l.card_id = w.id AND l.kind = 'support_conversation' ORDER BY l.added_at, l.target_id LIMIT 1) st ON true
    -- The host's words reach Support staff only.
    LEFT JOIN LATERAL (SELECT m0.* FROM public.messages m0
                        WHERE p_support AND m0.conversation_id = st.conversation_id AND m0.deleted_at IS NULL
                        ORDER BY m0.created_at DESC, m0.id DESC LIMIT 1) m ON true
   WHERE w.kind = 'ticket' AND w.archived_at IS NULL AND w.parent_id IS NULL
     AND (w.status <> 'done' OR (p_closed AND w.closed_at > now() - interval '90 days'))
  UNION ALL
  -- Never dropped: an open conversation the team was too small to people.
  SELECT NULL::uuid, NULL::bigint, public.issue_4677_conversation_title(st.id), 'todo', NULL::text, st.created_at,
         COALESCE(st.last_message_at, st.created_at), NULL::timestamptz, NULL::bigint,
         CASE WHEN st.visibility = 'internal' THEN 'internal' WHEN st.origin = 'staff' THEN 'staff' ELSE 'host' END,
         CASE WHEN st.visibility <> 'internal' AND (st.status = 'pending' OR st.last_sender_kind = 'staff') THEN 'host' ELSE 'us' END,
         false, NULL::integer, st.id, st.ticket_number, st.status, st.requester_user_id, st.brand_id, 1,
         m.created_at, left(m.content, 240),
         CASE WHEN m.id IS NULL THEN NULL WHEN m.is_internal THEN 'note'
              WHEN m.sender_id = st.requester_user_id OR NOT COALESCE(public.is_support_staff(m.sender_id), false) THEN 'host' ELSE 'team' END,
         true
    FROM public.support_tickets st
    LEFT JOIN LATERAL (SELECT m0.* FROM public.messages m0
                        WHERE p_support AND m0.conversation_id = st.conversation_id AND m0.deleted_at IS NULL
                        ORDER BY m0.created_at DESC, m0.id DESC LIMIT 1) m ON true
   -- Never had a request: one closed in Work is done (a later host message
   -- opens a new one through the trigger).
   WHERE st.status NOT IN ('resolved','closed')
     AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                      WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket')
  UNION ALL
  -- An app error seen while no owner could be found: listed until one is.
  SELECT NULL::uuid, NULL::bigint, public.issue_4677_app_error_title(r.screen, r.code), 'todo', NULL::text, r.first_seen_at,
         r.last_seen_at, NULL::timestamptz, NULL::bigint, 'app', 'us', false, r.seen_count, NULL::uuid, NULL::bigint, NULL::text,
         NULL::uuid, NULL::uuid, 0, NULL::timestamptz, NULL::text, NULL::text, true
    FROM public.ops_app_error_reports r
   WHERE r.card_id IS NULL AND r.seen_count > 0
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_rows(text, boolean, boolean) FROM PUBLIC, anon, authenticated;

-- The listed request owners who are active on the team now, in order, with
-- their names: who would own a request opened now (the same resolver as
-- issue_4677_request_people).
CREATE FUNCTION public.issue_4677_default_owners() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('email', z.e, 'name', public.ops_name(z.e)) ORDER BY z.o), '[]'::jsonb)
    FROM (SELECT DISTINCT ON (public.ops_team_email(c.x)) public.ops_team_email(c.x) AS e, c.o
            FROM public.ops_request_settings s, unnest(s.owner_emails) WITH ORDINALITY c(x, o)
           WHERE s.id AND public.ops_team_email(c.x) IS NOT NULL
           ORDER BY public.ops_team_email(c.x), c.o) z
$$;
REVOKE ALL ON FUNCTION public.issue_4677_default_owners() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.issue_4677_requests(p_filter text DEFAULT 'open') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v record; v_filter text := COALESCE(NULLIF(btrim(p_filter), ''), 'open'); v_rows jsonb; v_counts jsonb;
BEGIN
  SELECT * INTO v FROM public.ops_4420_ticket_ctx();
  IF v_filter NOT IN ('open','us','mine','app','closed') THEN
    RAISE EXCEPTION 'invalid_query: Filter must be open, us, mine, app or closed.' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
    'open', count(*),
    'us', count(*) FILTER (WHERE q.waiting = 'us'),
    'mine', count(*) FILTER (WHERE q.mine),
    'app', count(*) FILTER (WHERE q.source = 'app')) INTO v_counts
    FROM public.issue_4677_request_rows(v.actor_email, false, false) q;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'card_id', q.card_id, 'number', q.number, 'title', q.title, 'status', q.status, 'column', q.column_name,
      'revision', q.revision, 'created_at', q.created_at, 'quiet_since', q.updated_at, 'closed_at', q.closed_at,
      'source', q.source, 'waiting', q.waiting, 'mine', q.mine, 'seen_count', q.seen_count,
      'support_ticket_id', q.support_ticket_id, 'conversation_number', q.ticket_number, 'conversation_status', q.conv_status,
      'conversation_count', q.conversation_count, 'brand_id', q.brand_id, 'unowned', q.unowned,
      'brand_name', CASE WHEN q.brand_id IS NOT NULL THEN public.ops_link_label('brand', q.brand_id) END,
      'host_name', CASE WHEN v.is_support AND q.host_user_id IS NOT NULL AND q.source IN ('host','staff')
                        THEN (SELECT NULLIF(btrim(pr.display_name), '') FROM public.profiles pr WHERE pr.id = q.host_user_id) END,
      'last_message', CASE WHEN v.is_support AND q.last_at IS NOT NULL THEN jsonb_build_object('at', q.last_at, 'text', q.last_text, 'kind', q.last_kind) END,
      'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', p.email, 'name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                            FROM public.ops_work_people p WHERE p.card_id = q.card_id AND p.role = 'owner'), '[]'::jsonb),
      'watchers', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', p.email, 'name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                              FROM public.ops_work_people p WHERE p.card_id = q.card_id AND p.role = 'watcher'), '[]'::jsonb))
      ORDER BY q.sort_at DESC NULLS LAST, q.number DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT x.*, CASE WHEN v_filter = 'closed' THEN x.closed_at ELSE GREATEST(x.updated_at, COALESCE(x.last_at, x.updated_at)) END AS sort_at
            FROM public.issue_4677_request_rows(v.actor_email, v.is_support, v_filter = 'closed') x
           WHERE CASE v_filter WHEN 'closed' THEN x.status = 'done'
                               WHEN 'us' THEN x.status <> 'done' AND x.waiting = 'us'
                               WHEN 'mine' THEN x.status <> 'done' AND x.mine
                               WHEN 'app' THEN x.status <> 'done' AND x.source = 'app'
                               ELSE x.status <> 'done' END
           ORDER BY sort_at DESC NULLS LAST, x.number DESC
           LIMIT 200) q;
  RETURN jsonb_build_object('filter', v_filter, 'counts', v_counts, 'rows', v_rows, 'support', v.is_support,
    'default_owners', public.issue_4677_default_owners(),
    'can_set_default_owners', COALESCE(public.is_admin_user(), false) AND v.via IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_requests(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4677_requests(text) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_requests(text) IS
  '#4677: the Work Support panel. Open requests (Work cards of kind ticket, and open conversations with no request yet, unowned) with waiting on us / on the host, source (app, host, staff, internal), seen count, owners, watchers and quiet timer; host names and the last message for Support staff only. Support staff and Work board users only.';

-- ─────────────────────────────────────────────────────────────────────────
-- 5. New request: Message a host
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.issue_4677_request_create(p_request jsonb, p_request_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v record; v_replay jsonb; v_bad text; v_title text; v_message text; v_user uuid; v_brand uuid; v_vis text;
  v_conv uuid; v_ticket jsonb; v_number bigint; v_out jsonb; v_area text;
BEGIN
  SELECT * INTO v FROM public.ops_4420_ticket_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'people_only: A person messages a host from Work.' USING ERRCODE = '42501';
  END IF;
  IF NOT v.is_support THEN
    RAISE EXCEPTION 'support_required: Only Support staff message hosts.' USING ERRCODE = '42501';
  END IF;
  IF p_request_key IS NULL OR p_request_key !~ '^[A-Za-z0-9_-]{8,80}$' THEN
    RAISE EXCEPTION 'request_key_required: Send a request key of 8 to 80 letters, digits, - or _, new for a new request and unchanged for a repeat.' USING ERRCODE = '22023';
  END IF;
  IF p_request IS NULL OR jsonb_typeof(p_request) <> 'object' THEN
    RAISE EXCEPTION 'invalid_request: Send the request as an object.' USING ERRCODE = '22023';
  END IF;
  SELECT k INTO v_bad FROM jsonb_object_keys(p_request) k
   WHERE k NOT IN ('title','message','user_id','brand_id','owners','watchers','due_on','product_area','type') ORDER BY k LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '%', format('unknown_field: A request does not take "%s".', left(v_bad, 60)) USING ERRCODE = '22023';
  END IF;
  v_replay := public.ops_request_begin(v.actor_email, p_request_key || '-request', 'add', p_request);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  v_title := public.ops_one_line(CASE WHEN jsonb_typeof(p_request->'title') = 'string' THEN p_request->>'title' END);
  v_message := btrim(CASE WHEN jsonb_typeof(p_request->'message') = 'string' THEN p_request->>'message' END);
  IF v_title IS NULL OR char_length(v_title) NOT BETWEEN 3 AND 160 THEN
    RAISE EXCEPTION 'invalid_request: Title is missing. Say what the request is in 3 to 160 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_message IS NULL OR char_length(v_message) NOT BETWEEN 1 AND 8000 THEN
    RAISE EXCEPTION 'invalid_request: Write the message to the host (up to 8,000 characters).' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_request->'user_id') = 'string' AND public.ops_is_uuid(p_request->>'user_id') THEN v_user := (p_request->>'user_id')::uuid; END IF;
  IF jsonb_typeof(p_request->'brand_id') = 'string' AND public.ops_is_uuid(p_request->>'brand_id') THEN v_brand := (p_request->>'brand_id')::uuid; END IF;
  IF v_user IS NULL AND v_brand IS NULL THEN
    RAISE EXCEPTION 'invalid_request: Pick the host, or the brand whose team should read it.' USING ERRCODE = '22023';
  END IF;
  v_vis := CASE WHEN v_user IS NOT NULL THEN 'person' ELSE 'brand' END;
  v_area := public.ops_one_line(CASE WHEN jsonb_typeof(p_request->'product_area') = 'string' THEN p_request->>'product_area' END);

  -- The host conversation (its first message reaches the host as a push).
  v_conv := md5(v.actor_email || ':' || p_request_key || ':4677')::uuid;
  PERFORM public.issue_4382_create_staff_ticket(
    v_conv, v_vis, v_title, 'Request opened from Work.', v_user, v_brand, NULL, 'normal', v_area, NULL,
    now() + interval '1 day', 'We will follow up in this conversation.', v_message, ARRAY[]::uuid[]);
  SELECT st.ticket_number INTO v_number FROM public.support_tickets st WHERE st.id = v_conv;

  -- The request card, linked to it (ordinary ticket rules: the person picks the owner and watcher).
  v_ticket := public.ops_ticket_create(jsonb_build_object(
      'type', COALESCE(CASE WHEN jsonb_typeof(p_request->'type') = 'string' THEN p_request->>'type' END, 'question'),
      'title', v_title,
      'what_is_wrong', format('Mingla wrote to the host (Conversation %s). Read and reply in Work, Support.', v_number),
      'product_area', COALESCE(v_area, 'Support'),
      'conversation_ids', jsonb_build_array(v_conv::text),
      'created_from', 'conversation')
    || CASE WHEN v_brand IS NOT NULL THEN jsonb_build_object('brand_id', v_brand::text) ELSE '{}'::jsonb END
    || CASE WHEN p_request ? 'owners' THEN jsonb_build_object('owners', p_request->'owners') ELSE '{}'::jsonb END
    || CASE WHEN p_request ? 'watchers' THEN jsonb_build_object('watchers', p_request->'watchers') ELSE '{}'::jsonb END
    || CASE WHEN p_request ? 'due_on' THEN jsonb_build_object('due_on', p_request->'due_on') ELSE '{}'::jsonb END,
    p_request_key);
  IF v_ticket->>'status' IS DISTINCT FROM 'added' THEN
    -- Nothing is kept: the conversation and its push roll back with it.
    RAISE EXCEPTION '%', 'invalid_request: ' || COALESCE(v_ticket->>'message',
      (SELECT string_agg(f->>'message', ' ') FROM jsonb_array_elements(COALESCE(v_ticket->'fixes', '[]'::jsonb)) f),
      'The request was not made.') USING ERRCODE = '22023';
  END IF;
  v_out := jsonb_build_object('status', 'added', 'card', v_ticket->'card', 'support_ticket_id', v_conv, 'replayed', false);
  PERFORM public.ops_request_finish(v.actor_email, p_request_key || '-request', 'add', v_out);
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_create(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4677_request_create(jsonb, text) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_request_create(jsonb, text) IS
  '#4677: New request, Message a host. One transaction: the host conversation (issue_4382_create_staff_ticket, person or brand) and its request card (ops_ticket_create, linked). Support staff in person; replays on the same request key.';

-- ─────────────────────────────────────────────────────────────────────────
-- 5b. Default owners (admin only)
-- ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.issue_4677_default_owners_set(p_emails text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_actor text; v_list text[]; v_bad text;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_admin_user(), false) OR public.ops_4420_agent_via() IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden: Only an admin can choose who owns new requests.' USING ERRCODE = '42501';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_actor FROM auth.users u WHERE u.id = auth.uid();
  SELECT COALESCE(array_agg(z.e ORDER BY z.o), ARRAY[]::text[]) INTO v_list
    FROM (SELECT DISTINCT ON (lower(btrim(c.x))) lower(btrim(c.x)) AS e, c.o
            FROM unnest(COALESCE(p_emails, ARRAY[]::text[])) WITH ORDINALITY c(x, o)
           WHERE btrim(COALESCE(c.x, '')) <> ''
           ORDER BY lower(btrim(c.x)), c.o) z;
  IF cardinality(v_list) = 0 THEN
    RAISE EXCEPTION 'invalid_setting: Pick at least one person to own new requests.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_list) > 10 THEN
    RAISE EXCEPTION 'invalid_setting: Pick at most 10 people to own new requests.' USING ERRCODE = '22023';
  END IF;
  SELECT x INTO v_bad FROM unnest(v_list) x
   WHERE NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = x AND d.status = 'active') LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_setting: % is not an active teammate.', v_bad USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.ops_request_settings (id, owner_emails, updated_at, updated_by) VALUES (true, v_list, now(), v_actor)
  ON CONFLICT (id) DO UPDATE SET owner_emails = EXCLUDED.owner_emails, updated_at = now(), updated_by = EXCLUDED.updated_by;
  PERFORM public.ops_log_write(v_actor, NULL, 'setting_changed', 'info', NULL, NULL, NULL,
    format('%s set who owns new requests: %s.', public.ops_name(v_actor), (SELECT string_agg(public.ops_name(x), ', ') FROM unnest(v_list) x)),
    jsonb_build_object('key', 'request_owners'));
  RETURN jsonb_build_object('ok', true, 'default_owners', public.issue_4677_default_owners());
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_default_owners_set(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4677_default_owners_set(text[]) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_default_owners_set(text[]) IS
  '#4677: an admin, in person, sets who owns new requests (ops_request_settings.owner_emails): 1 to 10 active teammates, logged.';

-- ─────────────────────────────────────────────────────────────────────────
-- 6. Data: open conversations move onto Work (idempotent)
-- ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE r record; v_made integer := 0; v_skipped integer := 0; v_card uuid;
BEGIN
  FOR r IN SELECT st.id FROM public.support_tickets st
            WHERE st.status NOT IN ('resolved','closed')
              AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                               WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket'
                                 AND w.status <> 'done' AND w.archived_at IS NULL)
            ORDER BY st.created_at, st.id LOOP
    v_card := public.issue_4677_request_for_conversation(r.id, false);
    IF v_card IS NULL THEN v_skipped := v_skipped + 1; ELSE v_made := v_made + 1; END IF;
  END LOOP;
  RAISE NOTICE 'issue_4677: % open conversations moved onto Work as requests, % skipped (no owner and watcher).', v_made, v_skipped;
END;
$$;
