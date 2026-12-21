-- issue #3281 — guest-list export follow-ups (bundle 4).
--
-- 1. "Needs attention" in the file. biz_guest_roster_list counts a row whose
--    invite can be retried (canRetry) as needing attention; the export's
--    matcher did not, so the screen and the file disagreed on that filter.
-- 2. The file keeps the chosen sort. The rows are numbered (ord) by the
--    list's own rules ("Needs attention first" now ranks exactly as the list
--    does, and "Recent first" compares times, not text). The worker used to
--    re-sort every row by person id.
-- 3. Form answers for guests with no person record. brand_form_roster_export_answers
--    gains "unlinked", keyed by roster key, under the privacy rule written in
--    its body: never a guest whose record was erased or merged away, never a
--    borrowed account-level answer.
--
-- How the two new row keys travel. issue_3281_roster_export_rows_keyed (new,
-- service_role only) returns the rows with rosterKey and ord. The export
-- worker from this change calls it, and falls back to the old feed while
-- this migration is not applied. biz_offering_guest_roster_export_rows keeps
-- the exact 14 keys it always returned (in the chosen order), because an
-- export worker from before this change refuses a key it does not know and
-- fails the job for good. So this migration and the worker deploy are safe
-- in either order; guests with no record get their answers once both are in.
--
-- One index: brand_person_source_links(source_kind, source_id) over every
-- row. The two existing indexes cover live links only, and rule 2 of the
-- privacy rule must also see detached ones. Built in this transaction (a
-- short write lock on the link table; lock_timeout 10s).
--
-- Three function bodies re-emitted from the database the migration chain
-- builds (pg_get_functiondef), behind an md5 drift guard, with only the
-- hunks marked "#3281 export follow-ups" changed. CREATE OR REPLACE keeps
-- their grants.
--
-- Apply: Seth compares the three md5s below with production, applies this
-- file with the guarded helper, then reads back (true):
--   SELECT strpos(pg_get_functiondef('public.issue_3281_roster_export_rows_keyed(uuid)'::regprocedure),'#3281 export follow-ups')>0;
-- An export being retried across the apply can fail once (its prepared
-- checksum no longer matches); the host taps Export again.
-- Rollback: restore the three previous bodies from 20290113003281 (matcher,
-- rows) and 20281122014541 (answers), drop issue_3281_roster_export_rows_keyed
-- and the index. The worker falls back to the old feed.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.issue_3281_roster_export_matches(uuid)','5cfd6a102dd1008d054ac8839c92fe01'),
    ('public.biz_offering_guest_roster_export_rows(uuid)','c1686c3123318a747f6c9665fa680647'),
    ('public.brand_form_roster_export_answers(uuid)','373d66c097b0309cf6f518908f229c6e')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 export follow-ups drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

CREATE INDEX IF NOT EXISTS brand_person_source_links_any_source_idx
  ON public.brand_person_source_links(source_kind, source_id);

CREATE OR REPLACE FUNCTION public.issue_3281_roster_export_matches(p_job_id uuid)
 RETURNS TABLE(roster_key text, row_data jsonb, starts timestamp with time zone[], day_ids uuid[], methods text, free_qty integer, outside_qty integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v_job public.brand_people_export_jobs%ROWTYPE;
  v_booked_query jsonb; v_tz text; v_filter text; v_search text; v_day uuid;
BEGIN
  SELECT * INTO v_job FROM public.brand_people_export_jobs j WHERE j.id=p_job_id;
  IF NOT FOUND OR v_job.export_kind<>'offering_guest_roster' THEN
    RAISE EXCEPTION 'export_job_not_found' USING ERRCODE='P0002';
  END IF;
  v_search:=COALESCE(v_job.filter_json->>'search','');
  v_filter:=split_part(COALESCE(v_job.filter_json->>'filter','all'),'|',1);
  IF strpos(COALESCE(v_job.filter_json->>'filter',''),'|day=')>0 THEN
    v_day:=substring(v_job.filter_json->>'filter' FROM 'day=(.*)$')::uuid;
  END IF;
  v_booked_query:=public.issue_3281_booked_start_query(v_search);
  IF v_booked_query IS NOT NULL THEN v_tz:=public.issue_3281_offering_time_zone(v_job.scope_id); END IF;
  RETURN QUERY
  WITH projected AS MATERIALIZED (
    SELECT g.row_data FROM public.biz_guest_roster_project(v_job.scope_id) g
  ), booked AS (
    SELECT o.id::text AS order_id,o.booked_start_at AS start_at FROM public.orders o
    WHERE o.event_id=v_job.scope_id AND o.booked_start_at IS NOT NULL
      AND o.payment_status IN ('paid','partial_refund')
  ), row_starts AS (
    SELECT p.row_data->>'rosterKey' AS roster_key,array_agg(DISTINCT b.start_at ORDER BY b.start_at) AS starts
    FROM projected p CROSS JOIN LATERAL jsonb_array_elements_text(p.row_data->'orderIds') x(order_id)
    JOIN booked b ON b.order_id=lower(x.order_id)
    GROUP BY p.row_data->>'rosterKey'
  ), row_orders AS MATERIALIZED (
    SELECT p.row_data->>'rosterKey' AS roster_key,f.order_id,f.door_method,f.day_ids
    FROM projected p CROSS JOIN LATERAL jsonb_array_elements_text(p.row_data->'orderIds') x(order_id)
    JOIN public.issue_3281_roster_order_facts(v_job.scope_id) f ON f.order_id=lower(x.order_id)
  ), row_days AS (
    SELECT o.roster_key,array_agg(DISTINCT d) AS day_ids
    FROM row_orders o CROSS JOIN LATERAL unnest(o.day_ids) d
    GROUP BY o.roster_key
  ), row_free AS (
    SELECT o.roster_key,count(tk.id)::integer AS free_qty,
      count(tk.id) FILTER (WHERE tk.outside_capacity)::integer AS outside_qty
    FROM row_orders o
    JOIN public.order_line_items fl ON fl.order_id::text=o.order_id AND fl.free_with_line_item_id IS NOT NULL
    JOIN public.tickets tk ON tk.order_line_item_id=fl.id AND tk.status IN ('valid','used','transferred')
    GROUP BY o.roster_key
  ), row_facts AS (
    SELECT o.roster_key,
      string_agg(DISTINCT CASE o.door_method WHEN 'cash' THEN 'Cash' WHEN 'manual' THEN 'Manual'
        WHEN 'card_reader' THEN 'Card reader' WHEN 'pay_code' THEN 'Buyer''s phone'
        WHEN 'tap_to_pay' THEN 'Tap to Pay' ELSE o.door_method END,'; ') AS methods,
      max(rd.day_ids) AS day_ids
    FROM row_orders o LEFT JOIN row_days rd ON rd.roster_key=o.roster_key GROUP BY o.roster_key
  )
  SELECT r.row_data->>'rosterKey',r.row_data,rs.starts,rf.day_ids,rf.methods,
    COALESCE(fr.free_qty,0),COALESCE(fr.outside_qty,0)
  FROM projected r
  LEFT JOIN row_starts rs ON rs.roster_key=r.row_data->>'rosterKey'
  LEFT JOIN row_facts rf ON rf.roster_key=r.row_data->>'rosterKey'
  LEFT JOIN row_free fr ON fr.roster_key=r.row_data->>'rosterKey'
  WHERE (v_day IS NULL OR COALESCE(cardinality(rf.day_ids),0)=0 OR v_day=ANY(rf.day_ids))
    AND (v_search='' OR strpos(lower(r.row_data->>'displayName'),v_search)>0
      OR strpos(lower(COALESCE(r.row_data->>'contactLabel','')),v_search)>0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.row_data->'orderIds') order_id
        WHERE lower(order_id)=v_search)
      OR EXISTS (
        SELECT 1 FROM public.brand_person_contact_methods contact
        WHERE contact.brand_person_id=(r.row_data->>'personId')::uuid
          AND contact.record_state='active' AND contact.provenance_scope='brand_owned'
          AND contact.is_exportable
          AND strpos(lower(contact.normalized_value),v_search)>0
      )
      OR (v_booked_query IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(rs.starts) s(start_at)
        WHERE public.issue_3281_booked_start_matches(s.start_at,v_tz,v_booked_query))))
    AND CASE v_filter
      WHEN 'all' THEN true WHEN 'no_response' THEN r.row_data->>'primaryStatus'='not_responded'
      WHEN 'confirmed' THEN r.row_data->>'primaryStatus' IN ('bought_ticket','going')
      -- #3281 export follow-ups: a row whose invite can be retried needs
      -- attention on the list (biz_guest_roster_list), so it does in the file.
      WHEN 'needs_attention' THEN COALESCE((r.row_data->>'canRetry')::boolean,false)
        OR r.row_data->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')
      WHEN 'delivery_failed' THEN r.row_data->>'invitationStatus'='failed'
      WHEN 'suppressed' THEN r.row_data->>'invitationStatus'='suppressed_or_skipped'
      WHEN 'checked_in' THEN COALESCE((r.row_data->>'checkedIn')::boolean,false)
      WHEN 'not_checked_in' THEN NOT COALESCE((r.row_data->>'checkedIn')::boolean,false)
      WHEN 'not_yet' THEN r.row_data->>'primaryStatus' IN ('not_responded','not_sent','sending','invite_failed','suppressed_or_skipped')
      WHEN 'rsvpd' THEN r.row_data->>'rsvpId' IS NOT NULL
      WHEN 'ticketed' THEN (r.row_data->'party'->>'activeTickets')::integer>0
      ELSE r.row_data->>'primaryStatus'=v_filter END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.issue_3281_roster_export_rows_keyed(p_job_id uuid)
 RETURNS TABLE(row_data jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_job public.brand_people_export_jobs%ROWTYPE;
  v_zone text; v_day_count integer; -- #3281 roster parity
BEGIN
  SELECT * INTO v_job FROM public.brand_people_export_jobs WHERE id=p_job_id;
  IF NOT FOUND OR v_job.export_kind<>'offering_guest_roster' THEN
    RAISE EXCEPTION 'export_job_not_found' USING ERRCODE='P0002';
  END IF;
  IF NOT COALESCE((public.biz_guest_roster_rollout(v_job.brand_id)->>'exportEnabled')::boolean,false) THEN
    RAISE EXCEPTION 'guest_roster_export_disabled' USING ERRCODE='42501';
  END IF;
  -- #3281 roster parity (Seth, decision 1a): every guest on the roster for
  -- the job's filter, search and day is in the file. Which rows match is
  -- decided once, in issue_3281_roster_export_matches (the list's rules);
  -- nothing here leaves a matched row out, so issue_3281_roster_export_omitted
  -- (the worker's omitted count) is the true number left out.
  -- Contact stays #873's provenance rule: only a brand-owned, exportable
  -- contact of a linked person, never a contact for a guest with no record.
  v_zone:=public.issue_3281_offering_time_zone(v_job.scope_id);
  SELECT count(*) INTO v_day_count FROM public.issue_3281_roster_day_labels(v_job.scope_id);
  RETURN QUERY
  WITH matched AS MATERIALIZED (
    SELECT * FROM public.issue_3281_roster_export_matches(p_job_id)
  ), day_labels AS MATERIALIZED (
    SELECT * FROM public.issue_3281_roster_day_labels(v_job.scope_id)
  ), ordered AS MATERIALIZED (
    -- #3281 export follow-ups: each row's place in the job's sort, by the
    -- list's own rules (biz_guest_roster_list sort_rank / sort_name /
    -- sort_activity / sort_booked / sort_key), so the file keeps the order
    -- the host chose. Before, the worker re-sorted the file by person id.
    SELECT x.*,row_number() OVER (ORDER BY
      CASE WHEN v_job.filter_json->>'sort'='action_priority' THEN
        CASE WHEN COALESCE((x.row_data->>'canRetry')::boolean,false) THEN 0 ELSE
          CASE x.row_data->>'primaryStatus'
            WHEN 'invite_failed' THEN 0 WHEN 'awaiting_approval' THEN 1
            WHEN 'not_responded' THEN 2 WHEN 'waitlisted' THEN 3 ELSE 9 END END END,
      CASE WHEN v_job.filter_json->>'sort'='recent_first' THEN (x.row_data->>'latestActivityAt')::timestamptz END DESC,
      CASE WHEN v_job.filter_json->>'sort'='booked_start' THEN COALESCE(x.starts[1],'infinity'::timestamptz) END,
      CASE WHEN v_job.filter_json->>'sort' IN ('action_priority','name_asc','booked_start') THEN lower(x.row_data->>'displayName') END,
      CASE WHEN v_job.filter_json->>'sort'='name_desc' THEN lower(x.row_data->>'displayName') END DESC,
      x.roster_key) AS ord
    FROM matched x
  )
  SELECT jsonb_build_object(
    'personId',m.row_data->'personId','name',m.row_data->'displayName',
    'contact',CASE WHEN COALESCE((m.row_data->>'isExportable')::boolean,false) THEN m.row_data->'contactLabel' END,
    'status',CASE WHEN m.row_data->>'primaryStatus'='bought_ticket' AND COALESCE((m.row_data->>'guestList')::boolean,false)
      THEN 'Guest list' ELSE CASE m.row_data->>'primaryStatus'
      WHEN 'bought_ticket' THEN 'Bought ticket' WHEN 'going' THEN 'Going' WHEN 'awaiting_approval' THEN 'Awaiting approval'
      WHEN 'waitlisted' THEN 'Waitlisted' WHEN 'maybe' THEN 'Maybe' WHEN 'declined' THEN 'Declined' WHEN 'denied' THEN 'Denied'
      WHEN 'refunded' THEN 'Refunded' WHEN 'cancelled' THEN 'Cancelled' WHEN 'transferred' THEN 'Transferred'
      WHEN 'not_responded' THEN 'Not responded' WHEN 'removed' THEN 'Removed' WHEN 'existing_rsvp' THEN 'Existing RSVP'
      WHEN 'existing_buyer' THEN 'Existing buyer' WHEN 'unlinked_guest' THEN 'Unlinked guest' WHEN 'not_sent' THEN 'Not sent yet'
      WHEN 'sending' THEN 'Sending' WHEN 'invite_failed' THEN 'Invite failed' WHEN 'suppressed_or_skipped' THEN 'Suppressed / skipped'
      ELSE m.row_data->>'primaryStatus' END END,
    'invitation',CASE m.row_data->>'invitationStatus' WHEN 'not_sent' THEN 'Not sent yet' WHEN 'sending' THEN 'Sending'
      WHEN 'invited' THEN 'Invited' WHEN 'failed' THEN 'Invite failed' WHEN 'suppressed_or_skipped' THEN 'Suppressed / skipped'
      WHEN 'removed' THEN 'Removed' ELSE '' END,
    'partySize',m.row_data->'party'->'size','tickets',m.row_data->'party'->'activeTickets',
    'checkedIn',m.row_data->'party'->'checkedIn',
    'paymentMethod',COALESCE(m.methods,''),
    'bookedStart',COALESCE((SELECT string_agg(to_char(s.start_at AT TIME ZONE v_zone,'YYYY-MM-DD HH24:MI'),'; ' ORDER BY s.start_at)
      FROM unnest(m.starts) s(start_at)),''),
    'day',CASE WHEN COALESCE(cardinality(m.day_ids),0)=0 THEN ''
      WHEN v_day_count>=2 AND (SELECT count(*) FROM day_labels dl WHERE dl.event_date_id=ANY(m.day_ids))=v_day_count
        THEN 'All '||v_day_count||' dates'
      ELSE COALESCE((SELECT string_agg(dl.label,'; ' ORDER BY dl.ord) FROM day_labels dl WHERE dl.event_date_id=ANY(m.day_ids)),'') END,
    -- #4830: the offer's free tickets on this row's own orders (valid, used or
    -- transferred), so a guest with no person record never reads a made-up 0.
    'free',m.free_qty,'outsideCapacity',m.outside_qty,
    'lastActivityAt',m.row_data->'latestActivityAt',
    -- #3281 export follow-ups: not printed. rosterKey joins the form answers
    -- of a guest with no person record; ord is the row's place in the sort.
    'rosterKey',m.roster_key,'ord',m.ord
  ) FROM ordered m
  ORDER BY m.ord;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_roster_export_rows_keyed(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_roster_export_rows_keyed(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.biz_offering_guest_roster_export_rows(p_job_id uuid)
 RETURNS TABLE(row_data jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- #3281 export follow-ups: the rows, checks and order now live in
  -- issue_3281_roster_export_rows_keyed. This name keeps the exact keys it
  -- always returned, so an export worker from before that change (it refuses
  -- a key it does not know) keeps working whichever lands first.
  RETURN QUERY
  SELECT k.row_data - 'rosterKey' - 'ord'
  FROM public.issue_3281_roster_export_rows_keyed(p_job_id) k
  ORDER BY (k.row_data->>'ord')::integer;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brand_form_roster_export_answers(p_job_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_event uuid;
  v_brand uuid;
  v_form uuid;
  v_multi boolean;
  v_cols jsonb;
  v_rows jsonb;
  v_unlinked jsonb; -- #3281 export follow-ups
BEGIN
  SELECT j.scope_id, j.brand_id INTO v_event, v_brand
    FROM public.brand_people_export_jobs j
   WHERE j.id = p_job_id AND j.export_kind = 'offering_guest_roster';
  IF v_event IS NULL THEN RETURN jsonb_build_object('columns', '[]'::jsonb, 'rows', '{}'::jsonb, 'unlinked', '{}'::jsonb); END IF;
  SELECT a.form_id INTO v_form FROM public.brand_form_active_for_event(v_event) a WHERE a.brand_id = v_brand;
  IF v_form IS NULL THEN RETURN jsonb_build_object('columns', '[]'::jsonb, 'rows', '{}'::jsonb, 'unlinked', '{}'::jsonb); END IF;
  SELECT count(*) > 1 INTO v_multi FROM public.brand_form_versions v WHERE v.form_id = v_form;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('key', v.version || ':' || (q.value->>'id'),
           'header', CASE WHEN v_multi THEN (q.value->>'label') || ' (v' || v.version || ')' ELSE q.value->>'label' END)
           ORDER BY v.version, (q.value->>'position')::integer), '[]'::jsonb)
    INTO v_cols
    FROM public.brand_form_versions v
    CROSS JOIN LATERAL jsonb_array_elements(v.definition->'questions') q
   WHERE v.form_id = v_form;
  WITH people AS (
    SELECT l.brand_person_id AS person_id,
           (array_agg(l.source_id ORDER BY l.linked_at) FILTER (WHERE l.source_kind = 'event_rsvp'
              AND public.brand_form_subject_current('rsvp', l.source_id, v_event)))[1] AS rsvp_id,
           (array_agg(l.source_id ORDER BY l.linked_at) FILTER (WHERE l.source_kind = 'order'
              AND public.brand_form_subject_current('order', l.source_id, v_event)))[1] AS order_id
      FROM public.brand_person_source_links l
     WHERE l.brand_id = v_brand AND l.detached_at IS NULL AND l.source_kind IN ('event_rsvp', 'order')
     GROUP BY l.brand_person_id
  ), answered AS (
    SELECT p.person_id,
           CASE WHEN (public.brand_form_find_response(v_form, 'rsvp', p.rsvp_id)).id IS NOT NULL
                THEN public.brand_form_find_response(v_form, 'rsvp', p.rsvp_id)
                ELSE public.brand_form_find_response(v_form, 'order', p.order_id) END AS r
      FROM people p
     WHERE p.rsvp_id IS NOT NULL OR p.order_id IS NOT NULL
  )
  SELECT COALESCE(jsonb_object_agg(a.person_id, (
           SELECT COALESCE(jsonb_object_agg(v.version || ':' || (q.value->>'id'),
                    public.brand_form_answer_text(q.value, (a.r).answers->(q.value->>'id'))), '{}'::jsonb)
             FROM public.brand_form_versions v
             CROSS JOIN LATERAL jsonb_array_elements(v.definition->'questions') q
            WHERE v.id = (a.r).version_id AND (a.r).answers ? (q.value->>'id'))), '{}'::jsonb)
    INTO v_rows
    FROM answered a
   WHERE (a.r).id IS NOT NULL AND (a.r).verified
     -- #4541 R4.6: a Blast or Unknown reply is never a guest's answer.
     AND (a.r).source <> 'blast' AND NOT (a.r).unknown_owner AND (a.r).blast_contact_key IS NULL;
  -- #3281 export follow-ups: answers for roster rows that have no person
  -- record ('rsvp:<id>' / 'order:<id>', as biz_guest_roster_project keys
  -- them). Before, every such guest had blank answer columns.
  --
  -- Privacy rule. A row is here only when ALL of these hold:
  --   1. the answer was given for that very RSVP or order of this page (never
  --      an account-level answer borrowed from another page), is verified,
  --      and is not a Blast or Unknown reply;
  --   2. its RSVP or order has never had a person link, live or detached
  --      (erasure and merges detach links and never delete them, so a
  --      detached link means the guest once had a record);
  --   3. the RSVP or order is current for this page (brand_form_subject_current);
  --   4. none of its own addresses is under a brand erasure tombstone (an
  --      erased person who comes back cannot be linked again, so rule 2
  --      alone would print their new answers).
  -- A guest who fails any rule keeps blank answer columns, as before.
  -- Starts from the form's own answers (few) and probes links by
  -- brand_person_source_links_any_source_idx, so the cost follows the number
  -- of answers on the page, not the size of the event or of the link table.
  WITH own AS MATERIALIZED (
    SELECT 'rsvp:' || r.id::text AS roster_key, 'rsvp'::text AS kind, 'event_rsvp'::text AS link_kind, r.id,
           ARRAY[r.guest_email]::text[] AS emails, ARRAY[r.guest_phone]::text[] AS phones, resp AS r
      FROM public.brand_form_responses resp
      JOIN public.event_rsvps r ON r.id = resp.rsvp_id AND r.event_id = v_event
     WHERE resp.form_id = v_form AND resp.rsvp_id IS NOT NULL
       AND resp.verified AND resp.source <> 'blast' AND NOT resp.unknown_owner AND resp.blast_contact_key IS NULL
    UNION ALL
    SELECT 'order:' || o.id::text, 'order'::text, 'order'::text, o.id,
           ARRAY[o.buyer_email]::text[], ARRAY[o.buyer_phone_e164, o.buyer_phone]::text[], resp
      FROM public.brand_form_responses resp
      JOIN public.orders o ON o.id = resp.order_id AND o.event_id = v_event
     WHERE resp.form_id = v_form AND resp.order_id IS NOT NULL
       AND resp.verified AND resp.source <> 'blast' AND NOT resp.unknown_owner AND resp.blast_contact_key IS NULL
  ), never_linked AS MATERIALIZED (
    SELECT s.* FROM own s
     WHERE NOT EXISTS (
             SELECT 1 FROM public.brand_person_source_links l
              WHERE l.source_kind = s.link_kind AND l.source_id = s.id)
  )
  SELECT COALESCE(jsonb_object_agg(a.roster_key, (
           SELECT COALESCE(jsonb_object_agg(v.version || ':' || (q.value->>'id'),
                    public.brand_form_answer_text(q.value, (a.r).answers->(q.value->>'id'))), '{}'::jsonb)
             FROM public.brand_form_versions v
             CROSS JOIN LATERAL jsonb_array_elements(v.definition->'questions') q
            WHERE v.id = (a.r).version_id AND (a.r).answers ? (q.value->>'id'))), '{}'::jsonb)
    INTO v_unlinked
    FROM never_linked a
   WHERE public.brand_form_subject_current(a.kind, a.id, v_event)
     AND NOT EXISTS (SELECT 1 FROM unnest(a.emails) e(addr)
                      WHERE public.issue_1772_erasure_tombstoned(v_brand, 'email', e.addr))
     AND NOT EXISTS (SELECT 1 FROM unnest(a.phones) p(addr)
                      WHERE public.issue_1772_erasure_tombstoned(v_brand, 'phone', p.addr));
  RETURN jsonb_build_object('formId', v_form, 'columns', v_cols, 'rows', v_rows, 'unlinked', v_unlinked);
END;
$function$;

COMMIT;
