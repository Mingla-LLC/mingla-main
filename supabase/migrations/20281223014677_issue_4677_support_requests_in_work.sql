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
--    as a request with no owner yet (section 4), so it is never dropped.
--    Titles (Seth's calls on the walkthrough, #4677): a host's request
--    card is titled "Message from {first name} ({brand})", so the Work
--    board, its notices and its search never carry the host's words. The
--    Support panel shows admins and Support staff (is_support_staff) the
--    host's first message instead (first line with text, links removed, at
--    most 80 characters with an ellipsis), computed when it is read
--    (section 4, issue_4677_display_title); Work-board-only teammates see
--    the card title. Staff-created requests keep their typed title,
--    internal ones their staff subject, app errors their plain screen title
--    (one request per screen, the previous migration).
--    Instructions never carry customer text.
-- 1b. One status vocabulary: a request with one host conversation is
--    Waiting on us (card in a To do column, conversation open), Waiting on
--    host (card in an In progress column, conversation pending) or Closed
--    (card done). Either side moving moves the other (both triggers, quiet:
--    no host push), so the panel's Status and the board never disagree.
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
--    only, and so is a host request's title from the host's first line
--    (everyone else reads the plain card title). Anyone else is refused.
--    Live support: each row carries its assignee and whether it is
--    unclaimed (nobody has taken its host conversation); unclaimed rows
--    come first and are counted (counts.unclaimed). Each row's source is app (the app opened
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
-- 7. Live support (section 7): Take it and safe takeover
--    (claim_support_ticket with p_take_over, an internal takeover note,
--    "{name} from Mingla joined" for the host) and one assignee
--    (assigned_staff_id and the request's owners kept in step both ways).
-- Round 2 of the walkthrough: the panel's last line is a person's words
--    (never a system line); a host's request reads by the subject they typed
--    before the first-line rule; a host reply takes a request out of In
--    review back to To do; "Reopened automatically" is staff-only.
-- 6. Data: every open support conversation with no open request gets one
--    (idempotent: run twice, it adds nothing). This moves the open
--    "Internal only" staff conversations (#1026 to #1030 in production) and
--    any open host conversation onto Work before the Support inbox is
--    retired. No notification is sent for the backfill.
--
-- issue_4382_create_staff_ticket is kept (Message a host uses it with
-- visibility person or brand); Admin no longer offers its Internal only
-- path. Nothing is dropped. One existing function body is replaced:
-- claim_support_ticket(uuid, uuid) now calls the three-argument form, so it
-- never takes a conversation someone else holds (section 7).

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

-- A request title from a host's message: the first line that has words
-- once links are removed, spaces collapsed, at most 80 characters (79 and an
-- ellipsis when longer). NULL when nothing usable is left (the caller falls
-- back), so a card title (3 to 160 characters, one line) always fits.
-- Round 2 (Seth's walkthrough): a label left dangling by a removed link
-- ("Receipt: https://…") goes too: a trailing "word:" of up to three words
-- after the last full stop is dropped ("My payout failed. Receipt:" reads
-- "My payout failed."); a longer lead-in only loses its colon.
CREATE FUNCTION public.issue_4677_message_title(p_text text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_line text; v_t text; v_head text; v_tail text;
BEGIN
  IF p_text IS NULL THEN RETURN NULL; END IF;
  FOREACH v_line IN ARRAY regexp_split_to_array(normalize(p_text, NFC), E'\\r\\n|\\r|\\n') LOOP
    v_t := regexp_replace(v_line, '(https?://|www\.)[^[:space:]]+', ' ', 'gi');
    v_t := btrim(regexp_replace(v_t, '[[:space:][:cntrl:]]+', ' ', 'g'));
    WHILE v_t ~ ':$' LOOP
      v_head := substring(v_t FROM '^(.*[.!?…])[^.!?…]*$');
      v_tail := btrim(substr(v_t, COALESCE(char_length(v_head), 0) + 1));
      IF cardinality(regexp_split_to_array(v_tail, ' ')) <= 3 THEN
        v_t := btrim(COALESCE(v_head, ''));
      ELSE
        v_t := btrim(regexp_replace(v_t, '[[:space:]]*:+$', ''));
      END IF;
    END LOOP;
    EXIT WHEN v_t <> '';
  END LOOP;
  IF v_t IS NULL OR v_t = '' THEN RETURN NULL; END IF;
  IF char_length(v_t) > 80 THEN v_t := rtrim(left(v_t, 79)) || '…'; END IF;
  IF char_length(v_t) < 3 OR public.crm_name_key(v_t) = '' THEN RETURN NULL; END IF;
  RETURN v_t;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_message_title(text) FROM PUBLIC, anon, authenticated;

-- "Message from Bisi (Harmattan Club)": a host request's title before its
-- first message, or when that message has no usable words.
CREATE FUNCTION public.issue_4677_host_fallback_title(p_support_ticket_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT left(format('Message from %s%s',
      COALESCE(NULLIF(left(split_part(public.ops_one_line(pr.display_name), ' ', 1), 40), ''),
               CASE WHEN st.requester_segment = 'explorer' THEN 'a guest' ELSE 'a host' END),
      CASE WHEN st.brand_id IS NOT NULL AND public.ops_link_label('brand', st.brand_id) IS NOT NULL
           THEN ' (' || left(public.ops_one_line(public.ops_link_label('brand', st.brand_id)), 80) || ')' ELSE '' END), 160)
    FROM public.support_tickets st LEFT JOIN public.profiles pr ON pr.id = st.requester_user_id
   WHERE st.id = p_support_ticket_id
$$;
REVOKE ALL ON FUNCTION public.issue_4677_host_fallback_title(uuid) FROM PUBLIC, anon, authenticated;

-- The subject a host typed, or NULL when the conversation has none of its
-- own: empty, a default the server filled in (the topic's name or "Help
-- request", issue_4382_create_customer_ticket and the website path), or
-- the first line of the message copied in because the subject was left
-- empty.
CREATE FUNCTION public.issue_4677_host_subject(p_subject text, p_first_message text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_subject, '')) = '' THEN NULL
    WHEN btrim(p_subject) IN ('Payouts', 'Tickets and check-in', 'Events', 'Venue', 'Website change', 'Something is broken',
                              'Bookings and payments', 'An idea', 'Something is confusing', 'Account', 'Help request') THEN NULL
    WHEN btrim(p_subject) = left(NULLIF(btrim(split_part(COALESCE(p_first_message, ''), E'\n', 1)), ''), 80) THEN NULL
    ELSE public.issue_4677_message_title(p_subject) END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_host_subject(text, text) FROM PUBLIC, anon, authenticated;

-- The host's first message in a conversation (the text, NULL when none).
CREATE FUNCTION public.issue_4677_host_first_message(p_support_ticket_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.content FROM public.support_tickets st JOIN public.messages m ON m.conversation_id = st.conversation_id
   WHERE st.id = p_support_ticket_id AND m.deleted_at IS NULL AND m.is_internal IS NOT TRUE
     AND m.sender_id IS NOT NULL AND m.message_type IS DISTINCT FROM 'system'
     AND (m.sender_id = st.requester_user_id OR NOT COALESCE(public.is_support_staff(m.sender_id), false))
   ORDER BY m.created_at, m.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.issue_4677_host_first_message(uuid) FROM PUBLIC, anon, authenticated;

-- The host's own words as a title: the subject they typed ("My payout is
-- late", round 2 of Seth's walkthrough), else their first message's first
-- line. NULL when neither has usable words or the conversation is not a
-- host's. Read only by the Support panel for admins and Support staff
-- (issue_4677_display_title); never stored on a card, so no
-- Work-board-only read path can carry it.
CREATE FUNCTION public.issue_4677_host_words_title(p_support_ticket_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(public.issue_4677_host_subject(st.subject, fm.content), public.issue_4677_message_title(fm.content))
    FROM public.support_tickets st
    CROSS JOIN LATERAL (SELECT public.issue_4677_host_first_message(st.id) AS content) fm
   WHERE st.id = p_support_ticket_id AND st.visibility <> 'internal' AND st.origin <> 'staff'
$$;
REVOKE ALL ON FUNCTION public.issue_4677_host_words_title(uuid) FROM PUBLIC, anon, authenticated;

-- The request title for a conversation (the card title every Work board
-- user reads): an internal staff conversation keeps its staff subject; one
-- Mingla started (Message a host) its typed subject; a host's conversation
-- "Message from {first name} ({brand})", never the host's words.
CREATE FUNCTION public.issue_4677_conversation_title(p_support_ticket_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN st.visibility = 'internal' THEN left(btrim(format('Internal: %s (Conversation %s)', left(public.ops_one_line(st.subject), 110), st.ticket_number)), 160)
    WHEN st.origin = 'staff' AND char_length(COALESCE(public.ops_one_line(st.subject), '')) >= 3 THEN left(public.ops_one_line(st.subject), 160)
    ELSE public.issue_4677_host_fallback_title(st.id) END
    FROM public.support_tickets st WHERE st.id = p_support_ticket_id
$$;
REVOKE ALL ON FUNCTION public.issue_4677_conversation_title(uuid) FROM PUBLIC, anon, authenticated;

-- One open top-level card per title (ops_work_cards_open_title_key): two
-- hosts who both open with "Hello" get "Hello (Conversation 12)" for the
-- second, never a failed request. p_card_id is the card itself (a retitle
-- never clashes with its own title).
CREATE FUNCTION public.issue_4677_free_title(p_title text, p_support_ticket_id uuid, p_card_id uuid DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  -- (a closed card's title clashes with nothing)
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.ops_work_cards c WHERE c.id = p_card_id AND (c.status = 'done' OR c.archived_at IS NOT NULL))
               AND EXISTS (SELECT 1 FROM public.ops_work_cards w
                            WHERE w.title_key = public.crm_name_key(p_title) AND w.status <> 'done' AND w.archived_at IS NULL
                              AND w.parent_id IS NULL AND w.id IS DISTINCT FROM p_card_id)
              THEN left(p_title, 130) || format(' (Conversation %s)', (SELECT st.ticket_number FROM public.support_tickets st WHERE st.id = p_support_ticket_id))
              ELSE p_title END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_free_title(text, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- An automatic host request keeps the plain card title: one still carrying
-- an older automatic title (the pre-walkthrough "Host request from …
-- (Conversation N)", or the host's own first line, which an earlier build
-- of this branch stored on the card) takes "Message from {first name}
-- ({brand})". Run when the host writes and by the data step. A title
-- someone typed is never touched.
CREATE FUNCTION public.issue_4677_request_title_follow(p_support_ticket_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_title text; v_fallback text; v_words text; v_line text; v_n integer := 0; w record; v_free text;
BEGIN
  v_title := public.issue_4677_conversation_title(p_support_ticket_id);
  v_fallback := public.issue_4677_host_fallback_title(p_support_ticket_id);
  v_words := public.issue_4677_host_words_title(p_support_ticket_id);
  -- (an earlier build stored the first line itself, before subjects were read first)
  v_line := public.issue_4677_message_title(public.issue_4677_host_first_message(p_support_ticket_id));
  IF v_title IS NULL OR NOT EXISTS (SELECT 1 FROM public.support_tickets st WHERE st.id = p_support_ticket_id AND st.visibility <> 'internal' AND st.origin <> 'staff') THEN
    RETURN 0;
  END IF;
  FOR w IN SELECT x.id, x.title FROM public.ops_work_cards x
            WHERE x.auto_key = 'support_request:' || p_support_ticket_id::text AND x.kind = 'ticket' AND x.archived_at IS NULL
              AND (x.title = v_fallback OR x.title = public.issue_4677_free_title(v_fallback, p_support_ticket_id, x.id)
                   OR x.title = v_words OR x.title = public.issue_4677_free_title(v_words, p_support_ticket_id, x.id)
                   OR x.title = v_line OR x.title = public.issue_4677_free_title(v_line, p_support_ticket_id, x.id)
                   OR x.title ~ '^(Host|Explorer) request( from .+)? \(Conversation [0-9]+\)$')
            FOR UPDATE OF x LOOP
    v_free := public.issue_4677_free_title(v_title, p_support_ticket_id, w.id);
    CONTINUE WHEN v_free = w.title;
    UPDATE public.ops_work_cards x
       SET title = v_free, revision = x.revision + 1, updated_at = now(),
           updated_by = 'system@usemingla.com', updated_via = 'system'
     WHERE x.id = w.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_title_follow(uuid) FROM PUBLIC, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- 1b. One status vocabulary: the request's Status and the board column
-- ─────────────────────────────────────────────────────────────────────────
-- The host conversation a request follows: its only linked conversation,
-- when that reaches a host (a bug ticket with several reporters, and an
-- internal request, have none: they are moved on the board only).
CREATE FUNCTION public.issue_4677_request_conversation(p_card_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(st.id))[1] END
    FROM public.ops_work_links l JOIN public.support_tickets st ON st.id = l.target_id
   WHERE l.card_id = p_card_id AND l.kind = 'support_conversation'
  HAVING bool_and(st.visibility <> 'internal')
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_conversation(uuid) FROM PUBLIC, anon, authenticated;

-- Move an open request card to a group's first column (todo Waiting on us,
-- doing Waiting on host), as Mingla, recorded on the card. No-op when it is
-- already there, closed or archived. A card waiting In review for its
-- watcher to confirm the close is left there, except when the host writes
-- back (todo): the request is not done, so it leaves In review (which
-- withdraws the close, ops_4398_review_guard) and is Waiting on us again
-- (round 2 of Seth's walkthrough: a host reply always puts the card in To do).
CREATE FUNCTION public.issue_4677_request_card_follow(p_card_id uuid, p_grp text, p_why text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE c public.ops_work_cards; n public.ops_work_cards; v_before jsonb;
BEGIN
  IF p_grp NOT IN ('todo','doing') THEN RETURN false; END IF;
  SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = p_card_id FOR UPDATE;
  IF c.id IS NULL OR c.kind <> 'ticket' OR c.status NOT IN ('todo','doing') OR c.archived_at IS NOT NULL
     OR (c.review_requested_at IS NOT NULL AND p_grp <> 'todo')
     OR (c.status = p_grp AND c.review_requested_at IS NULL) THEN
    RETURN false;
  END IF;
  v_before := public.ops_card_snapshot(c.id);
  -- The group's first column, named (a card in another column of the same
  -- group, In review included, moves too).
  UPDATE public.ops_work_cards w SET status = p_grp, status_id = public.ops_status_default(p_grp), revision = w.revision + 1, updated_at = now(),
         updated_by = 'system@usemingla.com', updated_via = 'system'
   WHERE w.id = c.id RETURNING w.* INTO n;
  PERFORM public.ops_card_event(c.id, 'system@usemingla.com', 'system', 'status',
    left(format('%s: %s.', CASE p_grp WHEN 'doing' THEN 'Waiting on host' ELSE 'Waiting on us' END, p_why), 2000),
    v_before, public.ops_card_snapshot(c.id), c.revision, n.revision);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_card_follow(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- The conversation moved (Send and wait: pending; the host wrote back:
-- open): its request's card follows. Never fails the write that moved it.
CREATE FUNCTION public.issue_4677_conversation_status_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_card uuid;
BEGIN
  BEGIN
    FOR v_card IN SELECT w.id FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                   WHERE l.kind = 'support_conversation' AND l.target_id = NEW.id AND w.kind = 'ticket'
                     AND w.status IN ('todo','doing') AND w.archived_at IS NULL
                     AND public.issue_4677_request_conversation(w.id) = NEW.id LOOP
      PERFORM public.issue_4677_request_card_follow(v_card,
        CASE WHEN NEW.status = 'pending' THEN 'doing' ELSE 'todo' END,
        CASE WHEN NEW.status = 'pending' THEN format('Mingla replied in Conversation %s and waits for the host', NEW.ticket_number)
             ELSE format('the host wrote in Conversation %s', NEW.ticket_number) END);
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'issue_4677: request status not moved for support ticket % (% %)', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_conversation_status_follow() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_conversation_status_follow AFTER UPDATE OF status ON public.support_tickets
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('open','pending') AND NEW.visibility <> 'internal')
  EXECUTE FUNCTION public.issue_4677_conversation_status_follow();

-- The card moved on the board (or its Status picker): its conversation
-- follows, quietly (moving a card never pushes the host). A conversation a
-- host closed is left alone; Done goes through the close flow.
CREATE FUNCTION public.issue_4677_request_status_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE st public.support_tickets; v_to text; v_quiet text;
BEGIN
  SELECT * INTO st FROM public.support_tickets x WHERE x.id = public.issue_4677_request_conversation(NEW.id);
  IF st.id IS NULL THEN RETURN NULL; END IF;
  v_to := CASE WHEN NEW.status = 'doing' AND st.status IN ('new','open','resolved') THEN 'pending'
               WHEN NEW.status = 'todo' AND st.status IN ('pending','resolved') THEN 'open' END;
  IF v_to IS NULL THEN RETURN NULL; END IF;
  v_quiet := current_setting('mingla.support_quiet', true);
  PERFORM set_config('mingla.support_quiet', 'on', true);
  UPDATE public.support_tickets x
     SET status = v_to, resolved_at = CASE WHEN v_to = 'open' THEN NULL ELSE x.resolved_at END,
         support_workflow_revision = x.support_workflow_revision + 1
   WHERE x.id = st.id;
  PERFORM set_config('mingla.support_quiet', COALESCE(v_quiet, ''), true);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_request_status_follow() FROM PUBLIC, anon, authenticated;
-- (OF status_id too: a move into In review, ops_request_review, writes the
-- column only, and the group follows it in ops_4255_status_sync.)
CREATE TRIGGER issue_4677_request_status_follow AFTER UPDATE OF status, status_id ON public.ops_work_cards
  FOR EACH ROW WHEN (NEW.kind = 'ticket' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('todo','doing'))
  EXECUTE FUNCTION public.issue_4677_request_status_follow();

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
  v_title := public.issue_4677_free_title(public.issue_4677_conversation_title(st.id), st.id);
  v_area := left(COALESCE(NULLIF(btrim(st.product_area), ''), public.issue_4677_topic_label(st.topic), 'Support'), 120);

  INSERT INTO public.ops_work_cards (title, instructions, done_means, status, kind, due_on, due_source, sprint_id, plan,
    created_by, created_via, updated_by, updated_via, auto_key)
  VALUES (v_title,
    CASE WHEN v_internal
      THEN format('Moved from the Support inbox (Conversation %s, internal only). Read the team notes in Work, Support, do the work and close this request.', st.ticket_number)
      ELSE format('A %s wrote to Mingla (Conversation %s). Read and reply in Work, Support, and close this request when it is sorted.',
        CASE WHEN st.requester_segment = 'explorer' THEN 'guest' ELSE 'host' END, st.ticket_number) END,
    'Answered or done, and the host told when they wrote in.',
    -- 1b: a conversation already waiting on the host starts in In progress.
    CASE WHEN st.status = 'pending' AND NOT v_internal THEN 'doing' ELSE 'todo' END,
    'ticket', v_today + 7, 'explicit', public.ops_sprint_ensure(v_today), '[]'::jsonb,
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
    -- An older automatic title gives way to the plain one (section 1).
    PERFORM public.issue_4677_request_title_follow(st.id);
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
      -- Round 2 of Seth's walkthrough: a host message always means Waiting
      -- on us, so the card is in To do whatever moved it (In progress, In
      -- review) and whether or not the conversation's status changed. A
      -- request that follows several conversations is moved on the board only.
      IF public.issue_4677_request_conversation(w.id) = st.id THEN
        PERFORM public.issue_4677_request_card_follow(w.id, 'todo', format('the host wrote in Conversation %s', st.ticket_number));
      END IF;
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
  last_at timestamptz, last_text text, last_kind text, last_sender uuid, unowned boolean, assigned_staff_id uuid, auto_title boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id, w.number, w.title, w.status, s.name, w.created_at, w.updated_at, w.closed_at, w.revision,
         CASE WHEN t.created_from = 'app_error' THEN 'app'
              WHEN st.id IS NOT NULL AND st.visibility <> 'internal' AND st.origin = 'staff' THEN 'staff'
              WHEN st.id IS NOT NULL AND st.visibility <> 'internal' THEN 'host' ELSE 'internal' END,
         -- 1b: the card's column is the one truth (Send keeps Waiting on us).
         CASE WHEN w.status = 'done' THEN 'closed'
              WHEN w.status = 'doing' AND public.issue_4677_request_conversation(w.id) IS NOT NULL THEN 'host'
              ELSE 'us' END,
         EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = p_actor),
         -- (#4677 grouped by screen: the screen's count while this is its request, else this request's own sightings)
         CASE WHEN t.created_from = 'app_error' THEN COALESCE(
           (SELECT g.seen_count FROM public.ops_app_error_groups g WHERE g.card_id = w.id LIMIT 1),
           (SELECT count(*)::integer FROM public.ops_app_error_hits h WHERE h.card_id = w.id)) END,
         st.id, st.ticket_number, st.status, st.requester_user_id,
         COALESCE(st.brand_id, (SELECT l.target_id FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'brand' ORDER BY l.added_at LIMIT 1)),
         (SELECT count(*)::integer FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'support_conversation'),
         m.created_at, left(m.content, 240),
         CASE WHEN m.id IS NULL THEN NULL WHEN m.is_internal THEN 'note'
              WHEN m.sender_id = st.requester_user_id OR NOT COALESCE(public.is_support_staff(m.sender_id), false) THEN 'host' ELSE 'team' END,
         m.sender_id, false, st.assigned_staff_id,
         -- Still the automatic plain title (section 1), so the panel may show its reader the host's words.
         w.auto_key = 'support_request:' || st.id::text
           AND w.title IN (public.issue_4677_host_fallback_title(st.id),
                           public.issue_4677_free_title(public.issue_4677_host_fallback_title(st.id), st.id, w.id),
                           -- (still suffixed after the request it clashed with closed)
                           left(public.issue_4677_host_fallback_title(st.id), 130) || format(' (Conversation %s)', st.ticket_number))
    FROM public.ops_work_cards w
    JOIN public.ops_work_tickets t ON t.card_id = w.id
    LEFT JOIN public.ops_work_statuses s ON s.id = w.status_id
    LEFT JOIN LATERAL (SELECT x.* FROM public.ops_work_links l JOIN public.support_tickets x ON x.id = l.target_id
                        WHERE l.card_id = w.id AND l.kind = 'support_conversation' ORDER BY l.added_at, l.target_id LIMIT 1) st ON true
    -- The host's words reach Support staff only.
    LEFT JOIN LATERAL (SELECT m0.* FROM public.messages m0
                        WHERE p_support AND m0.conversation_id = st.conversation_id AND m0.deleted_at IS NULL
                          -- (round 2: a person's words, never a system line such as "Reopened automatically")
                          AND m0.message_type IS DISTINCT FROM 'system' AND m0.sender_id IS NOT NULL
                        ORDER BY m0.created_at DESC, m0.id DESC LIMIT 1) m ON true
   WHERE w.kind = 'ticket' AND w.archived_at IS NULL AND w.parent_id IS NULL
     AND (w.status <> 'done' OR (p_closed AND w.closed_at > now() - interval '90 days'))
  UNION ALL
  -- Never dropped: an open conversation the team was too small to people.
  SELECT NULL::uuid, NULL::bigint, public.issue_4677_conversation_title(st.id), 'todo', NULL::text, st.created_at,
         COALESCE(st.last_message_at, st.created_at), NULL::timestamptz, NULL::bigint,
         CASE WHEN st.visibility = 'internal' THEN 'internal' WHEN st.origin = 'staff' THEN 'staff' ELSE 'host' END,
         CASE WHEN st.visibility <> 'internal' AND st.status = 'pending' THEN 'host' ELSE 'us' END,
         false, NULL::integer, st.id, st.ticket_number, st.status, st.requester_user_id, st.brand_id, 1,
         m.created_at, left(m.content, 240),
         CASE WHEN m.id IS NULL THEN NULL WHEN m.is_internal THEN 'note'
              WHEN m.sender_id = st.requester_user_id OR NOT COALESCE(public.is_support_staff(m.sender_id), false) THEN 'host' ELSE 'team' END,
         m.sender_id, true, st.assigned_staff_id, true
    FROM public.support_tickets st
    LEFT JOIN LATERAL (SELECT m0.* FROM public.messages m0
                        WHERE p_support AND m0.conversation_id = st.conversation_id AND m0.deleted_at IS NULL
                          -- (round 2: a person's words, never a system line such as "Reopened automatically")
                          AND m0.message_type IS DISTINCT FROM 'system' AND m0.sender_id IS NOT NULL
                        ORDER BY m0.created_at DESC, m0.id DESC LIMIT 1) m ON true
   -- Never had a request: one closed in Work is done (a later host message
   -- opens a new one through the trigger).
   WHERE st.status NOT IN ('resolved','closed')
     AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                      WHERE l.kind = 'support_conversation' AND l.target_id = st.id AND w.kind = 'ticket')
  UNION ALL
  -- A screen's app error seen while no owner could be found: listed until one is.
  SELECT NULL::uuid, NULL::bigint, public.issue_4677_app_error_title(g.screen), 'todo', NULL::text, g.first_seen_at,
         g.last_seen_at, NULL::timestamptz, NULL::bigint, 'app', 'us', false, g.seen_count, NULL::uuid, NULL::bigint, NULL::text,
         NULL::uuid, NULL::uuid, 0, NULL::timestamptz, NULL::text, NULL::text, NULL::uuid, true, NULL::uuid, false
    FROM public.ops_app_error_groups g
   WHERE g.card_id IS NULL AND g.seen_count > 0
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

-- The title a reader sees in the Support panel: admins and Support staff
-- (p_support) read an automatic host request by the host's first message;
-- everyone else reads the card title ("Message from {first name}
-- ({brand})"). Seth's privacy call on the walkthrough (#4677).
CREATE FUNCTION public.issue_4677_display_title(p_title text, p_support boolean, p_source text, p_auto boolean,
  p_support_ticket_id uuid, p_conversation_count integer) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_support AND p_auto AND p_source = 'host' AND p_support_ticket_id IS NOT NULL AND COALESCE(p_conversation_count, 0) <= 1
              THEN COALESCE(public.issue_4677_host_words_title(p_support_ticket_id), p_title)
              -- #4677 retest P4: the " (Conversation N)" that keeps a second open request from the same
              -- host unique on the board (ops_work_cards_open_title_key) is not shown in the panel.
              WHEN p_auto AND p_source = 'host' THEN regexp_replace(p_title, ' \(Conversation [0-9]+\)$', '')
              ELSE p_title END
$$;
REVOKE ALL ON FUNCTION public.issue_4677_display_title(text, boolean, text, boolean, uuid, integer) FROM PUBLIC, anon, authenticated;

-- Live support (Seth's walkthrough additions): a request whose one host
-- conversation nobody has taken yet (assigned_staff_id is null), or an
-- unowned row, is "unclaimed": the queue. Open, Waiting on us and Mine list
-- the queue first. Each row carries its assignee (who has it; also its
-- first owner, section 7) and whether "Take it" applies (one conversation).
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
    'app', count(*) FILTER (WHERE q.source = 'app'),
    'unclaimed', count(*) FILTER (WHERE q.unowned OR (q.support_ticket_id IS NOT NULL AND q.assigned_staff_id IS NULL AND q.conversation_count = 1))) INTO v_counts
    FROM public.issue_4677_request_rows(v.actor_email, false, false) q;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'card_id', q.card_id, 'number', q.number,
      'title', public.issue_4677_display_title(q.title, v.is_support, q.source, q.auto_title, q.support_ticket_id, q.conversation_count),
      'status', q.status, 'column', q.column_name,
      'revision', q.revision, 'created_at', q.created_at, 'quiet_since', q.updated_at, 'closed_at', q.closed_at,
      'source', q.source, 'waiting', q.waiting, 'mine', q.mine, 'seen_count', q.seen_count,
      'support_ticket_id', q.support_ticket_id, 'conversation_number', q.ticket_number, 'conversation_status', q.conv_status,
      'conversation_count', q.conversation_count, 'brand_id', q.brand_id, 'unowned', q.unowned,
      'unclaimed', q.unclaimed,
      'claimable', q.support_ticket_id IS NOT NULL AND q.conversation_count = 1 AND q.status <> 'done',
      'assignee', CASE WHEN q.assigned_staff_id IS NOT NULL THEN jsonb_build_object(
                    'id', q.assigned_staff_id, 'name', public.issue_4677_staff_name(q.assigned_staff_id),
                    'email', public.issue_4677_user_team_email(q.assigned_staff_id), 'me', q.assigned_staff_id = auth.uid()) END,
      'brand_name', CASE WHEN q.brand_id IS NOT NULL THEN public.ops_link_label('brand', q.brand_id) END,
      'host_name', CASE WHEN v.is_support AND q.host_user_id IS NOT NULL AND q.source IN ('host','staff')
                        THEN (SELECT NULLIF(btrim(pr.display_name), '') FROM public.profiles pr WHERE pr.id = q.host_user_id) END,
      'last_message', CASE WHEN v.is_support AND q.last_at IS NOT NULL THEN jsonb_build_object('at', q.last_at, 'text', q.last_text, 'kind', q.last_kind,
                           -- #4677 polish: who a team line is from ("Taofeek: ..."), and whether it is the reader's own ("You: ...")
                           'sender_name', CASE WHEN q.last_kind = 'team' THEN public.issue_4677_staff_name(q.last_sender) END,
                           'mine', COALESCE(q.last_kind = 'team' AND q.last_sender = auth.uid(), false)) END,
      -- The assignee is the first owner (section 7), then the order they were added.
      'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', p.email, 'name', public.ops_name(p.email))
                                   ORDER BY (p.email IS NOT DISTINCT FROM public.issue_4677_user_team_email(q.assigned_staff_id)) DESC, p.added_at, p.email)
                            FROM public.ops_work_people p WHERE p.card_id = q.card_id AND p.role = 'owner'), '[]'::jsonb),
      'watchers', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', p.email, 'name', public.ops_name(p.email)) ORDER BY p.added_at, p.email)
                              FROM public.ops_work_people p WHERE p.card_id = q.card_id AND p.role = 'watcher'), '[]'::jsonb))
      ORDER BY q.unclaimed DESC, q.assigned_me DESC, q.sort_at DESC NULLS LAST, q.support_ticket_id DESC NULLS LAST, q.number DESC), '[]'::jsonb) INTO v_rows
    FROM (SELECT x.*, CASE WHEN v_filter = 'closed' THEN x.closed_at ELSE GREATEST(x.updated_at, COALESCE(x.last_at, x.updated_at)) END AS sort_at,
                 (v_filter <> 'closed' AND x.status <> 'done'
                  AND (x.unowned OR (x.support_ticket_id IS NOT NULL AND x.assigned_staff_id IS NULL AND x.conversation_count = 1))) AS unclaimed,
                 -- #4677 retest P3-4: the same order as the Host app's staff inbox: unclaimed, then yours, then the rest.
                 COALESCE(x.assigned_staff_id = auth.uid(), false) AS assigned_me
            FROM public.issue_4677_request_rows(v.actor_email, v.is_support, v_filter = 'closed') x
           WHERE CASE v_filter WHEN 'closed' THEN x.status = 'done'
                               WHEN 'us' THEN x.status <> 'done' AND x.waiting = 'us'
                               WHEN 'mine' THEN x.status <> 'done' AND x.mine
                               WHEN 'app' THEN x.status <> 'done' AND x.source = 'app'
                               ELSE x.status <> 'done' END
           ORDER BY unclaimed DESC, assigned_me DESC, sort_at DESC NULLS LAST, x.support_ticket_id DESC NULLS LAST, x.number DESC
           LIMIT 200) q;
  RETURN jsonb_build_object('filter', v_filter, 'counts', v_counts, 'rows', v_rows, 'support', v.is_support,
    'default_owners', public.issue_4677_default_owners(),
    'can_set_default_owners', COALESCE(public.is_admin_user(), false) AND v.via IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_requests(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4677_requests(text) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_requests(text) IS
  '#4677: the Work Support panel. Open requests (Work cards of kind ticket, and open conversations with no request yet, unowned) with waiting on us / on the host, source (app, host, staff, internal), seen count, owners (assignee first), watchers, assignee, unclaimed (listed first) and quiet timer; host names, the last message and a host request titled by the host''s first line for admins and Support staff only, everyone else reads the plain card title. Support staff and Work board users only.';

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
  -- Section 7, one assignee: the conversation is held by an owner of its
  -- request (the first chosen owner who is Support staff and not a default
  -- owner, when the creator does not own it).
  PERFORM public.issue_4677_owners_to_assignee((v_ticket->'card'->>'id')::uuid,
    public.ops_team_email(CASE WHEN jsonb_typeof(p_request->'owners') = 'array' THEN p_request->'owners'->>0 END));
  -- 1b: Mingla wrote first, so the request waits on the host (its conversation is pending).
  IF (SELECT st.status FROM public.support_tickets st WHERE st.id = v_conv) = 'pending' THEN
    PERFORM public.issue_4677_request_card_follow((v_ticket->'card'->>'id')::uuid, 'doing', 'Mingla wrote to the host');
    v_ticket := jsonb_set(v_ticket, '{card}', public.ops_card_json(
      (SELECT w FROM public.ops_work_cards w WHERE w.id = (v_ticket->'card'->>'id')::uuid), public.ops_today(NULL)));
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
-- 7. Live support: Take it, safe takeover, one assignee
-- ─────────────────────────────────────────────────────────────────────────
-- Seth's walkthrough additions (#4677), restoring what retiring the desk
-- lost:
--   * claim_support_ticket(ticket, staff, take_over) refuses (PT409
--     claimed_by_other, DETAIL the holder's name) when another staff member
--     holds the conversation, unless take_over is true; a takeover writes an
--     internal note "Ray took over from Kunle."; a claim or takeover tells
--     the host "{name} from Mingla joined" (a system line, no push). The
--     two-argument form stays for callers that predate take_over and never
--     takes over.
--   * One assignee: support_tickets.assigned_staff_id and the request card's
--     owners stay in step both ways. The assignee is made an owner (and
--     listed first); a previous holder who is not a default owner leaves
--     the owners. Taking the holder off the owners hands the conversation to
--     the most recently added owner who is Support staff and not a default
--     owner (else nobody: it is back in the queue); adding such an owner to
--     an unclaimed request makes them its assignee. Default owners stay
--     co-owners and never become the assignee by being listed. A claim on
--     a conversation that never had a request opens its request, owned by
--     the claimer. Neither side fails the write that moved the other; a
--     GUC (mingla.support_assign_sync) keeps the two triggers from echoing.

-- A staff member's name for the host and the team: their Support display
-- name, else their profile name; never an email address.
CREATE FUNCTION public.issue_4677_staff_name(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT left(btrim(x.v), 80) FROM unnest(ARRAY[
        (SELECT s.display_name FROM public.support_staff s WHERE s.user_id = p_user),
        (SELECT pr.display_name FROM public.profiles pr WHERE pr.id = p_user),
        (SELECT concat_ws(' ', pr.first_name, pr.last_name) FROM public.profiles pr WHERE pr.id = p_user),
        (SELECT pr.username FROM public.profiles pr WHERE pr.id = p_user)]) WITH ORDINALITY x(v, o)
     WHERE btrim(COALESCE(x.v, '')) <> '' AND position('@' IN x.v) = 0
     ORDER BY x.o LIMIT 1), 'A Mingla teammate')
$$;
REVOKE ALL ON FUNCTION public.issue_4677_staff_name(uuid) FROM PUBLIC, anon, authenticated;

-- #4677 retest P3-2: the Host app's staff inbox names who has a conversation
-- ("Seth has this"), like Admin. Support staff and admins only; only names
-- of people who hold a support conversation; never an email.
CREATE FUNCTION public.issue_4677_support_holder_names(p_users uuid[]) RETURNS TABLE (user_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, public.issue_4677_staff_name(u.id)
    FROM (SELECT DISTINCT x AS id FROM unnest(COALESCE(p_users, '{}'::uuid[])) x WHERE x IS NOT NULL LIMIT 200) u
   WHERE (COALESCE(public.is_support_staff(auth.uid()), false) OR COALESCE(public.is_admin_user(), false))
     AND EXISTS (SELECT 1 FROM public.support_tickets st WHERE st.assigned_staff_id = u.id)
$$;
REVOKE ALL ON FUNCTION public.issue_4677_support_holder_names(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_4677_support_holder_names(uuid[]) TO authenticated;
COMMENT ON FUNCTION public.issue_4677_support_holder_names(uuid[]) IS
  '#4677: names of the staff who hold support conversations, for the Host app staff inbox ("Seth has this"). Support staff and admins only; never an email.';

-- A user's Work team email (NULL when they are not an active teammate).
CREATE FUNCTION public.issue_4677_user_team_email(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.ops_team_email(u.email) FROM auth.users u WHERE u.id = p_user $$;
REVOKE ALL ON FUNCTION public.issue_4677_user_team_email(uuid) FROM PUBLIC, anon, authenticated;

-- The Support staff member (or admin) behind a team email, else NULL.
CREATE FUNCTION public.issue_4677_team_user(p_email text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id FROM auth.users u
   WHERE p_email IS NOT NULL AND lower(btrim(u.email)) = p_email AND public.issue_4382_is_staff(u.id)
   ORDER BY u.created_at, u.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.issue_4677_team_user(text) FROM PUBLIC, anon, authenticated;

-- Is this team email one of the default request owners (ops_request_settings)?
CREATE FUNCTION public.issue_4677_is_default_owner(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.ops_request_settings s, unnest(s.owner_emails) x
     WHERE s.id AND public.ops_team_email(x) = p_email)
$$;
REVOKE ALL ON FUNCTION public.issue_4677_is_default_owner(text) FROM PUBLIC, anon, authenticated;

-- "Ray from Mingla joined": the host sees who is helping. A system line (no
-- sender, so no push and no host-reply notice), on a conversation a host
-- can read only.
CREATE FUNCTION public.issue_4677_joined_line(p_support_ticket_id uuid, p_user uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.messages (conversation_id, sender_id, content, message_type, created_at)
  SELECT st.conversation_id, NULL, format('%s from Mingla joined', public.issue_4677_staff_name(p_user)), 'system', clock_timestamp()
    FROM public.support_tickets st
   WHERE st.id = p_support_ticket_id AND p_user IS NOT NULL AND st.visibility <> 'internal' AND st.conversation_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.issue_4677_joined_line(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Round 2 of Seth's walkthrough: "Reopened automatically" (written by
-- issue_4382_post_support_message when a host reply reopens a conversation)
-- is a note for the team, never shown to the host: it is stored internal,
-- so the restrictive messages policy hides it from the host and Explorer
-- apps while Admin and the staff inbox still show it. "{name} from Mingla
-- joined" stays visible to the host. Existing lines follow in the data step.
CREATE FUNCTION public.issue_4677_staff_only_system_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.is_internal := true;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_staff_only_system_line() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_staff_only_system_line BEFORE INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.message_type = 'system' AND NEW.sender_id IS NULL AND NEW.content = 'Reopened automatically'
                     AND NEW.is_internal IS NOT TRUE)
  EXECUTE FUNCTION public.issue_4677_staff_only_system_line();

-- The assignee moved (a claim, a takeover, a hand-off): every open request
-- that follows this one conversation makes the new holder an owner, first,
-- and drops a previous holder who is not a default owner (kept as the
-- watcher when nobody else watches). A card that would be left with no
-- watcher is left as it was (logged). Returns the cards changed.
CREATE FUNCTION public.issue_4677_assignee_to_cards(p_support_ticket_id uuid, p_old uuid, p_new uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  w record; n public.ops_work_cards; v_new text := public.issue_4677_user_team_email(p_new);
  v_old text := public.issue_4677_user_team_email(p_old); v_owners text[]; v_watchers text[]; v_before jsonb;
  v_guard text := current_setting('mingla.support_assign_sync', true); v_n integer := 0;
BEGIN
  IF v_new IS NULL AND v_old IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('mingla.support_assign_sync', 'on', true);
  FOR w IN SELECT x.* FROM public.ops_work_links l JOIN public.ops_work_cards x ON x.id = l.card_id
            WHERE l.kind = 'support_conversation' AND l.target_id = p_support_ticket_id AND x.kind = 'ticket'
              AND x.status <> 'done' AND x.archived_at IS NULL
              AND public.issue_4677_request_conversation(x.id) = p_support_ticket_id
            FOR UPDATE OF x LOOP
    SELECT COALESCE(array_agg(p.email ORDER BY p.added_at, p.email), ARRAY[]::text[]) INTO v_owners
      FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner';
    SELECT COALESCE(array_agg(p.email ORDER BY p.added_at, p.email), ARRAY[]::text[]) INTO v_watchers
      FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'watcher';
    IF v_new IS NOT NULL THEN
      v_owners := ARRAY[v_new] || array_remove(v_owners, v_new);
      v_watchers := array_remove(v_watchers, v_new);
    END IF;
    IF v_old IS NOT NULL AND v_old IS DISTINCT FROM v_new AND v_old = ANY (v_owners)
       AND NOT public.issue_4677_is_default_owner(v_old) AND cardinality(v_owners) > 1 THEN
      v_owners := array_remove(v_owners, v_old);
      IF cardinality(v_watchers) = 0 THEN v_watchers := ARRAY[v_old]; END IF;
    END IF;
    IF cardinality(v_watchers) = 0 THEN
      SELECT COALESCE(array_agg(t.email), ARRAY[]::text[]) INTO v_watchers
        FROM (SELECT c.email FROM public.issue_4677_team_candidates() c WHERE NOT (c.email = ANY (v_owners))
               ORDER BY c.rank, c.since NULLS LAST, c.email LIMIT 1) t;
    END IF;
    v_owners := v_owners[1:10];
    IF cardinality(v_watchers) = 0 THEN
      PERFORM public.ops_log_write('system@usemingla.com', 'system', 'auto_added', 'info', w.id, 'work_card', w.id,
        format('T%s keeps its owners: nobody would be left to watch it.', w.number), jsonb_build_object('support_ticket_id', p_support_ticket_id));
      CONTINUE;
    END IF;
    CONTINUE WHEN ARRAY(SELECT x FROM unnest(v_owners) x ORDER BY x) = public.ops_card_people(w.id, 'owner')
              AND ARRAY(SELECT x FROM unnest(v_watchers) x ORDER BY x) = public.ops_card_people(w.id, 'watcher');
    v_before := public.ops_card_snapshot(w.id);
    PERFORM public.ops_people_set(w.id, v_owners, v_watchers, 'system@usemingla.com', NULL);
    UPDATE public.ops_work_cards x SET revision = x.revision + 1, updated_at = now(),
           updated_by = 'system@usemingla.com', updated_via = 'system'
     WHERE x.id = w.id RETURNING x.* INTO n;
    PERFORM public.ops_card_event(w.id, 'system@usemingla.com', 'system', 'people',
      CASE WHEN p_new IS NULL THEN 'Nobody has this request now.'
           ELSE format('%s has this request now.', public.issue_4677_staff_name(p_new)) END,
      v_before, public.ops_card_snapshot(w.id), w.revision, n.revision);
    v_n := v_n + 1;
  END LOOP;
  PERFORM set_config('mingla.support_assign_sync', COALESCE(v_guard, ''), true);
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_assignee_to_cards(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- The owners moved: the conversation's assignee follows (one assignee). The
-- holder stays while they own the request; taken off, the conversation goes
-- to p_prefer when that is a non-default Support owner, else the most
-- recently added one, else nobody. An unclaimed request takes p_prefer
-- (an owner just added who is Support staff and not a default owner). A
-- holder who is not on the Work team is never moved by the owners. Returns
-- the new assignee when it changed.
CREATE FUNCTION public.issue_4677_owners_to_assignee(p_card_id uuid, p_prefer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  st public.support_tickets; v_holder text; v_user uuid; v_owners text[];
  v_guard text := current_setting('mingla.support_assign_sync', true);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.id = p_card_id AND w.kind = 'ticket'
                    AND w.status <> 'done' AND w.archived_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO st FROM public.support_tickets x WHERE x.id = public.issue_4677_request_conversation(p_card_id) FOR UPDATE;
  IF st.id IS NULL OR st.status = 'closed' THEN RETURN NULL; END IF;
  v_owners := public.ops_card_people(p_card_id, 'owner');
  IF p_prefer IS NOT NULL AND p_prefer = ANY (v_owners) AND NOT public.issue_4677_is_default_owner(p_prefer) THEN
    v_user := public.issue_4677_team_user(p_prefer);
  END IF;
  IF st.assigned_staff_id IS NOT NULL THEN
    v_holder := public.issue_4677_user_team_email(st.assigned_staff_id);
    IF v_holder IS NULL OR v_holder = ANY (v_owners) THEN RETURN NULL; END IF;
    IF v_user IS NULL THEN
      SELECT public.issue_4677_team_user(p.email) INTO v_user FROM public.ops_work_people p
       WHERE p.card_id = p_card_id AND p.role = 'owner' AND NOT public.issue_4677_is_default_owner(p.email)
         AND public.issue_4677_team_user(p.email) IS NOT NULL
       ORDER BY p.added_at DESC, p.email LIMIT 1;
    END IF;
  ELSIF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_user IS NOT DISTINCT FROM st.assigned_staff_id THEN RETURN NULL; END IF;
  PERFORM set_config('mingla.support_assign_sync', 'on', true);
  UPDATE public.support_tickets x SET assigned_staff_id = v_user,
         status = CASE WHEN v_user IS NOT NULL AND x.status = 'new' THEN 'open' ELSE x.status END
   WHERE x.id = st.id;
  PERFORM set_config('mingla.support_assign_sync', COALESCE(v_guard, ''), true);
  IF v_user IS NOT NULL THEN
    INSERT INTO public.conversation_participants (conversation_id, user_id) VALUES (st.conversation_id, v_user)
    ON CONFLICT (conversation_id, user_id) DO NOTHING;
    PERFORM public.issue_4677_joined_line(st.id, v_user);
  END IF;
  INSERT INTO public.support_audit_log (actor_user_id, action, ticket_id, metadata)
  VALUES (COALESCE(v_user, auth.uid()), 'ticket_claimed', st.id,
          jsonb_build_object('from_owners', true, 'from', st.assigned_staff_id, 'to', v_user));
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_owners_to_assignee(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.issue_4677_assignee_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('mingla.support_assign_sync', true) = 'on' THEN RETURN NULL; END IF;
  BEGIN
    IF NEW.assigned_staff_id IS NOT NULL AND NEW.status NOT IN ('resolved','closed')
       AND NOT EXISTS (SELECT 1 FROM public.ops_work_links l JOIN public.ops_work_cards w ON w.id = l.card_id
                        WHERE l.kind = 'support_conversation' AND l.target_id = NEW.id AND w.kind = 'ticket') THEN
      -- Claimed before it ever had a request (listed unowned): it opens now, the claimer owning it.
      PERFORM public.issue_4677_request_for_conversation(NEW.id, true);
    ELSE
      PERFORM public.issue_4677_assignee_to_cards(NEW.id, OLD.assigned_staff_id, NEW.assigned_staff_id);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'issue_4677: request owners not moved for support ticket % (% %)', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_assignee_follow() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_assignee_follow AFTER UPDATE OF assigned_staff_id ON public.support_tickets
  FOR EACH ROW WHEN (NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id)
  EXECUTE FUNCTION public.issue_4677_assignee_follow();

CREATE FUNCTION public.issue_4677_owner_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('mingla.support_assign_sync', true) = 'on' THEN RETURN NULL; END IF;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.role = 'owner' THEN PERFORM public.issue_4677_owners_to_assignee(OLD.card_id, NULL); END IF;
    ELSIF NEW.role = 'owner' THEN
      PERFORM public.issue_4677_owners_to_assignee(NEW.card_id, NEW.email);
    ELSIF TG_OP = 'UPDATE' AND OLD.role = 'owner' THEN
      PERFORM public.issue_4677_owners_to_assignee(NEW.card_id, NULL);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'issue_4677: request assignee not moved for card % (% %)',
      CASE WHEN TG_OP = 'DELETE' THEN OLD.card_id ELSE NEW.card_id END, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_4677_owner_follow() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4677_owner_follow AFTER INSERT OR DELETE OR UPDATE OF role ON public.ops_work_people
  FOR EACH ROW EXECUTE FUNCTION public.issue_4677_owner_follow();

-- From its latest definition (20260921000000, META-ORCH-1104), with safe
-- takeover. Service role only (the support-claim edge function, which
-- passes the verified caller as p_staff_id).
CREATE FUNCTION public.claim_support_ticket(p_ticket_id uuid, p_staff_id uuid, p_take_over boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE st public.support_tickets; v_name text; v_old_name text;
BEGIN
  IF p_staff_id IS NULL THEN
    RAISE EXCEPTION 'staff_required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO st FROM public.support_tickets x WHERE x.id = p_ticket_id FOR UPDATE;
  IF st.id IS NULL OR st.conversation_id IS NULL THEN
    RAISE EXCEPTION 'ticket_not_found' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.conversation_participants (conversation_id, user_id) VALUES (st.conversation_id, p_staff_id)
  ON CONFLICT (conversation_id, user_id) DO NOTHING;
  IF st.assigned_staff_id = p_staff_id THEN
    RETURN jsonb_build_object('status', 'already_yours', 'ticket_id', st.id, 'assigned_staff_id', p_staff_id);
  END IF;
  IF st.assigned_staff_id IS NOT NULL AND NOT COALESCE(p_take_over, false) THEN
    RAISE EXCEPTION 'claimed_by_other' USING ERRCODE = 'PT409',
      DETAIL = public.issue_4677_staff_name(st.assigned_staff_id), HINT = st.assigned_staff_id::text;
  END IF;
  v_name := public.issue_4677_staff_name(p_staff_id);
  UPDATE public.support_tickets x
     SET assigned_staff_id = p_staff_id, status = CASE WHEN x.status = 'new' THEN 'open' ELSE x.status END
   WHERE x.id = st.id;
  IF st.assigned_staff_id IS NOT NULL THEN
    v_old_name := public.issue_4677_staff_name(st.assigned_staff_id);
    INSERT INTO public.messages (conversation_id, sender_id, content, message_type, is_internal,
                                 sender_display_name_snapshot, sender_role_snapshot, created_at)
    VALUES (st.conversation_id, p_staff_id, format('%s took over from %s.', v_name, v_old_name), 'text', true,
            v_name, 'Mingla Support', clock_timestamp());
  END IF;
  PERFORM public.issue_4677_joined_line(st.id, p_staff_id);
  RETURN jsonb_build_object('status', CASE WHEN st.assigned_staff_id IS NULL THEN 'claimed' ELSE 'took_over' END,
    'ticket_id', st.id, 'assigned_staff_id', p_staff_id,
    'took_over_from', st.assigned_staff_id, 'took_over_from_name', v_old_name);
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_support_ticket(uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_support_ticket(uuid, uuid, boolean) FROM anon, authenticated;
COMMENT ON FUNCTION public.claim_support_ticket(uuid, uuid, boolean) IS
  '#4677: claim a support conversation for p_staff_id (service role only). Refuses (PT409 claimed_by_other, DETAIL holder name) when another staff member holds it unless p_take_over; a takeover adds an internal note; tells the host "{name} from Mingla joined". The request card owners follow (issue_4677_assignee_follow).';

-- The two-argument form (callers that predate take_over) never takes over.
CREATE OR REPLACE FUNCTION public.claim_support_ticket(p_ticket_id uuid, p_staff_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  PERFORM public.claim_support_ticket(p_ticket_id, p_staff_id, false);
END; $function$;
REVOKE ALL ON FUNCTION public.claim_support_ticket(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_support_ticket(uuid, uuid) FROM anon, authenticated;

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
  -- Titles and columns of requests made before the walkthrough corrections
  -- (idempotent): host requests carry the plain "Message from …" title
  -- (never the host's words), and the card's column matches its
  -- conversation (pending: In progress).
  v_made := 0;
  FOR r IN SELECT st.id FROM public.support_tickets st
            WHERE st.visibility <> 'internal' AND st.origin <> 'staff'
              AND EXISTS (SELECT 1 FROM public.ops_work_cards w WHERE w.auto_key = 'support_request:' || st.id::text) LOOP
    v_made := v_made + public.issue_4677_request_title_follow(r.id);
  END LOOP;
  v_skipped := 0;
  FOR r IN SELECT w.id, st.status AS conv_status FROM public.ops_work_cards w
             JOIN public.support_tickets st ON st.id = public.issue_4677_request_conversation(w.id)
            WHERE w.kind = 'ticket' AND w.archived_at IS NULL AND w.status IN ('todo','doing')
              AND w.review_requested_at IS NULL  -- (a close waiting for its watcher is left alone)
              AND w.status <> CASE WHEN st.status = 'pending' THEN 'doing' ELSE 'todo' END
              AND st.status IN ('open','pending') LOOP
    IF public.issue_4677_request_card_follow(r.id, CASE WHEN r.conv_status = 'pending' THEN 'doing' ELSE 'todo' END,
         'lined up with its conversation') THEN v_skipped := v_skipped + 1; END IF;
  END LOOP;
  RAISE NOTICE 'issue_4677: % request titles set to the plain title, % request columns lined up.', v_made, v_skipped;
  -- Section 7 (idempotent): an open request's conversation holder who is
  -- on the team owns the request, first.
  v_made := 0;
  FOR r IN SELECT st.id, st.assigned_staff_id FROM public.support_tickets st
            WHERE st.assigned_staff_id IS NOT NULL AND st.status NOT IN ('resolved','closed') LOOP
    v_made := v_made + public.issue_4677_assignee_to_cards(r.id, NULL, r.assigned_staff_id);
  END LOOP;
  RAISE NOTICE 'issue_4677: % requests now owned by the person who has their conversation.', v_made;
  -- Round 2 (idempotent): "Reopened automatically" lines already written
  -- become staff-only, like new ones (issue_4677_staff_only_system_line).
  UPDATE public.messages m SET is_internal = true
   WHERE m.message_type = 'system' AND m.sender_id IS NULL AND m.content = 'Reopened automatically'
     AND m.is_internal IS NOT TRUE
     AND EXISTS (SELECT 1 FROM public.support_tickets st WHERE st.conversation_id = m.conversation_id);
  GET DIAGNOSTICS v_made = ROW_COUNT;
  RAISE NOTICE 'issue_4677: % "Reopened automatically" lines made staff-only.', v_made;
END;
$$;
