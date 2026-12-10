-- issue #3281 — the server guest roster keeps everything the legacy guests
-- screen shows, so it can be on for every host (scope items 1, 2 and 3 of the
-- all-brand switch-on; the screen half is in mingla-business).
--
-- 1. Door sales. Since #4063 a door sale is an order (orders.door_payment_method;
--    door_sales_ledger rows all carry an order — production on 10 Dec 2026: 4
--    ledger rows, 0 without an order), so the roster already listed them, but
--    as "Unlinked guest" rows that never counted as confirmed: a walk-up cash
--    sale has no email or phone to link to a person. Now an unlinked order
--    reads its commerce truth with the same ladder a linked person uses
--    (bought ticket, refunded, cancelled, transferred; otherwise still
--    unlinked), a door sale with no name reads "Walk-up" as on the legacy
--    screen, and every row carries paymentMethods (the door methods of its
--    orders: cash, manual, card_reader, pay_code, tap_to_pay) for the pill.
-- 2. Multi-day events. biz_guest_roster_list rows carry eventDateIds (the days
--    their passes name), p_filter may add one day as '<filter>|day=<uuid>',
--    and the summary carries days. The rule is the legacy screen's
--    (guestDayFilter.ts): a row is on a day when one of its passes names that
--    day; a row whose passes name no day, or that has no order, is on every
--    day. Door sales follow their passes' day too (since #3281's door active
--    date a door pass names one). The day is part of p_filter, so it is part
--    of queryHash and a cursor never crosses days. Every filter without '|'
--    behaves as before.
-- 2b. The guest-count rule (#4830, approved by Seth): a guest is a live ticket
--    (valid, used or transferred) on a paid or partly refunded order, of any
--    kind; a door sale counts once, through its order, never again from
--    door_sales_ledger. The summary gains guests (the event's total) and days
--    (the same per event day). A row's checkedIn now counts only live tickets
--    on paid or partly refunded orders, so a refunded order whose tickets were
--    left valid or used (two refunded door sales in production) is never
--    checked in. A row's activeTickets keeps #873's meaning (valid or used on
--    a paid order), so a buyer's transferred ticket still reads as transfer
--    history on their row. The Guests footer (issue_4830_event_guest_capacity,
--    #4830) follows the same rule: a ticket on a refunded or unpaid order is
--    never a guest or a place used.
-- 3. Export (Seth, decision 1a on #3281). Every guest the roster lists for
--    the job's filter, search and day is in the file: unlinked buyers and
--    door sales ("Walk-up") included, with name, status, party size, tickets,
--    checked in, payment method, booked start, day and the offer's free
--    tickets, but no contact details. Contact keeps #873's provenance rule:
--    only a brand-owned, exportable contact of a linked person. Who matches is
--    decided once (issue_3281_roster_export_matches), and
--    issue_3281_roster_export_omitted gives the worker the true number left
--    out (0 only when nobody is), which biz_get_brand_people_export_job now
--    returns to the Host. Before this, unlinked rows were silently dropped,
--    and the rows carried keys the worker refuses, so no roster file could
--    be built at all.
--    The export follows the day chip: biz_export_brand_people accepts
--    '<filter>|day=<uuid>' for the guest roster, as the list does.
--
-- Safe alone on production. Apply order (tester P1-1): this migration
-- first; then merge (web deploy) and the approved Host OTA; then
-- 20290113013281 (every brand on) last. With today's flags (read on, single,
-- bulk and export off) and every brand but the internal QA brand dark, the
-- legacy guests screen reads none of these functions except the Guests
-- footer, which only stops counting tickets on refunded or unpaid orders;
-- current Host builds ignore the new fields, never send '|day=' and cannot
-- export (export is off).
--
-- Bodies are re-emitted verbatim from the database the migration chain builds
-- (pg_get_functiondef), behind an md5 drift guard read from production on
-- 10 Dec 2026, with only the hunks marked "#3281 roster parity" added. Grants
-- are kept by CREATE OR REPLACE; the three new helpers are callable only by
-- the roster functions' owner, and the omitted count by service_role only.
--
-- BEFORE MERGE: Seth applies this migration alone (20290113013281 waits for
-- the Host release), then reads back (true):
--   SELECT strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),'#3281 roster parity')>0;
-- Older Host builds never send '|day=' and ignore the new fields; the export
-- worker that writes the new columns deploys with the merge, after this.
-- Rollback: restore the seven previous bodies (no data changes here).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_guest_roster_project(uuid)','070083313332f58596539309dab2864f'),
    ('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','06c9be78250a5faa3692cb998f7cce72'),
    ('public.biz_offering_guest_roster_export_rows(uuid)','6fda366bfae78bda6b554705b4f6dd1e'),
    ('public.issue_4830_event_guest_capacity(uuid)','b4296ca934d7fafaabea1952e582b4e5'),
    ('public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','4c9c8b141c5b7bf1d0ab8295302d7da6'),
    ('public.biz_get_brand_people_export_job(uuid)','5ca218ddcbf21b69c61f34b626c2e8fc')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 roster parity drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- 1. Helpers. Not SECURITY DEFINER; only the roster functions call them, as
--    their owner. No client role, service_role included, may call them.
-- ---------------------------------------------------------------------------

-- Each order of the event: its door payment method (NULL online) and the
-- event days its passes name (every pass, as the legacy screen reads them).
CREATE OR REPLACE FUNCTION public.issue_3281_roster_order_facts(p_event_id uuid)
 RETURNS TABLE(order_id text, door_method text, day_ids uuid[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT o.id::text,o.door_payment_method,
    COALESCE(array_agg(DISTINCT d.event_date_id) FILTER (WHERE d.event_date_id IS NOT NULL),'{}'::uuid[])
  FROM public.orders o
  LEFT JOIN public.tickets t ON t.order_id=o.id
  LEFT JOIN public.ticket_event_dates d ON d.ticket_id=t.id
  WHERE o.event_id=p_event_id
  GROUP BY o.id
$function$;

-- The event's days, in date order, labelled as the Host app labels them
-- ("Sat 12 Sept", en-GB short, in each day's own zone; UTC when the zone is
-- unknown or not shaped like a zone name).
CREATE OR REPLACE FUNCTION public.issue_3281_roster_day_labels(p_event_id uuid)
 RETURNS TABLE(event_date_id uuid, label text, ord integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r record; v_tz text; v_local timestamp; n integer:=0;
BEGIN
  FOR r IN SELECT d.id,d.start_at,d.timezone FROM public.event_dates d
           WHERE d.event_id=p_event_id ORDER BY d.start_at,d.id LOOP
    v_tz:=CASE WHEN r.timezone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' THEN r.timezone ELSE 'UTC' END;
    BEGIN
      v_local:=r.start_at AT TIME ZONE v_tz;
    EXCEPTION WHEN invalid_parameter_value THEN
      v_local:=r.start_at AT TIME ZONE 'UTC';
    END;
    n:=n+1;
    event_date_id:=r.id; ord:=n;
    label:=to_char(v_local,'Dy FMDD ')||CASE WHEN extract(month FROM v_local)=9 THEN 'Sept' ELSE to_char(v_local,'Mon') END;
    RETURN NEXT;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_roster_order_facts(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_3281_roster_day_labels(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The guest roster rows a roster export job covers: the job's status filter,
-- search (names, exportable contacts, order references, booked times) and day,
-- by the list's rules. One place decides, so the export rows and the omitted
-- count can never disagree about who should be in the file.
CREATE OR REPLACE FUNCTION public.issue_3281_roster_export_matches(p_job_id uuid)
 RETURNS TABLE(roster_key text, row_data jsonb, starts timestamp with time zone[], day_ids uuid[], methods text,
   free_qty integer, outside_qty integer)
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
      WHEN 'needs_attention' THEN r.row_data->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')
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

REVOKE ALL ON FUNCTION public.issue_3281_roster_export_matches(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------
-- 2. biz_guest_roster_project: unlinked order rows (door sales among them).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_guest_roster_project(p_event_id uuid)
 RETURNS TABLE(row_data jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH event_row AS (
  SELECT e.id,e.brand_id FROM public.events e
  WHERE e.id=p_event_id AND e.deleted_at IS NULL
), canonical_people AS (
  SELECT DISTINCT p.id,p.display_name,p.avatar_url,p.updated_at
  FROM event_row e
  JOIN public.brand_people p ON p.brand_id=e.brand_id AND p.record_status='active'
  WHERE EXISTS (SELECT 1 FROM public.brand_offering_invites i WHERE i.event_id=e.id AND i.brand_person_id=p.id)
     OR EXISTS (
       SELECT 1 FROM public.brand_person_source_links l
       LEFT JOIN public.event_rsvps r ON l.source_kind='event_rsvp' AND r.id=l.source_id
       LEFT JOIN public.orders o ON l.source_kind='order' AND o.id=l.source_id
       LEFT JOIN public.tickets t ON l.source_kind='ticket_holder' AND t.id=l.source_id
       WHERE l.brand_person_id=p.id AND l.detached_at IS NULL
         AND COALESCE(r.event_id,o.event_id,t.event_id)=e.id
     )
), projected AS (
  SELECT
    'person:'||p.id::text AS roster_key,
    p.id AS person_id,
    p.display_name,
    p.avatar_url,
    invite.id AS invite_id,
    invite.status AS invite_record_status,
    invite.invited_at,
    rsvp.id AS rsvp_id,
    rsvp.rsvp_status,
    rsvp.approval_status,
    rsvp.updated_at AS rsvp_at,
    COALESCE(1+rsvp.plus_count,0) AS rsvp_party_size,
    COALESCE(commerce.order_ids,'{}'::uuid[]) AS order_ids,
    COALESCE(commerce.active_tickets,0) AS active_tickets,
    COALESCE(commerce.comp_active_tickets,0) AS comp_active_tickets,
    COALESCE(commerce.refunded_tickets,0) AS refunded_tickets,
    COALESCE(commerce.transferred_tickets,0) AS transferred_tickets,
    GREATEST(COALESCE(commerce.checked_in,0),
      CASE WHEN rsvp.checked_in_at IS NOT NULL THEN 1 ELSE 0 END
        + COALESCE(rsvp_party.checked_in,0)) AS checked_in,
    COALESCE(commerce.has_buyer,false) AS has_buyer,
    COALESCE(commerce.has_refund,false) AS has_refund,
    COALESCE(commerce.has_cancel,false) AS has_cancel,
    COALESCE(commerce.has_transfer,false) AS has_transfer,
    COALESCE(delivery.accepted,false) AS accepted,
    COALESCE(delivery.has_inflight,false) AS has_inflight,
    COALESCE(delivery.has_failure,false) AS has_failure,
    COALESCE(delivery.all_policy_blocked,false) AS all_policy_blocked,
    COALESCE(delivery.retryable,false) AS retryable,
    COALESCE(delivery.attempts,'[]'::jsonb) AS attempts,
    delivery.last_contact_at,
    delivery.last_reminder_at,
    contact.contact_label,
    GREATEST(p.updated_at,invite.updated_at,rsvp.updated_at,commerce.activity_at,delivery.activity_at) AS activity_at
  FROM canonical_people p
  LEFT JOIN LATERAL (
    SELECT i.* FROM public.brand_offering_invites i
    WHERE i.event_id=p_event_id AND i.brand_person_id=p.id
    ORDER BY i.updated_at DESC,i.id DESC LIMIT 1
  ) invite ON true
  LEFT JOIN LATERAL (
    SELECT r.* FROM public.brand_person_source_links l
    JOIN public.event_rsvps r ON l.source_kind='event_rsvp' AND r.id=l.source_id
    WHERE l.brand_person_id=p.id AND l.detached_at IS NULL AND r.event_id=p_event_id
    ORDER BY r.updated_at DESC,r.id DESC LIMIT 1
  ) rsvp ON true
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE g.checked_in_at IS NOT NULL)::integer AS checked_in
    FROM public.event_rsvp_guests g WHERE g.rsvp_id=rsvp.id
  ) rsvp_party ON true
  LEFT JOIN LATERAL (
    WITH person_tickets AS (
      SELECT DISTINCT t.*,o.id AS linked_order_id,o.payment_status,o.updated_at AS order_updated_at
      FROM public.tickets t JOIN public.orders o ON o.id=t.order_id
      WHERE t.event_id=p_event_id AND (
        EXISTS (SELECT 1 FROM public.brand_person_source_links holder
          WHERE holder.brand_person_id=p.id AND holder.source_kind='ticket_holder'
            AND holder.source_id=t.id AND holder.detached_at IS NULL)
        OR (EXISTS (SELECT 1 FROM public.brand_person_source_links buyer
              WHERE buyer.brand_person_id=p.id AND buyer.source_kind='order'
                AND buyer.source_id=o.id AND buyer.detached_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM public.brand_person_source_links holder
              WHERE holder.source_kind='ticket_holder' AND holder.source_id=t.id
                AND holder.detached_at IS NULL))
      )
    )
    SELECT array_agg(DISTINCT t.linked_order_id ORDER BY t.linked_order_id) AS order_ids,
      count(t.id) FILTER (WHERE o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used'))::integer AS active_tickets,
      count(t.id) FILTER (WHERE o.source='comp' AND o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used'))::integer AS comp_active_tickets,
      count(t.id) FILTER (WHERE t.status='refunded')::integer AS refunded_tickets,
      count(t.id) FILTER (WHERE t.status='transferred')::integer AS transferred_tickets,
      -- #3281 roster parity: only a live ticket on a paid order is a guest let in.
      count(t.id) FILTER (WHERE (t.status='used' OR t.used_at IS NOT NULL)
        AND o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used','transferred'))::integer AS checked_in,
      count(DISTINCT t.linked_order_id)>0 AS has_buyer,
      bool_or(o.payment_status IN ('refunded','partial_refund') OR t.status='refunded') AS has_refund,
      bool_or(o.payment_status='cancelled' OR t.status='void') AS has_cancel,
      bool_or(t.status='transferred') AS has_transfer,
      max(GREATEST(t.order_updated_at,t.created_at,COALESCE(t.used_at,t.created_at))) AS activity_at
    FROM person_tickets t JOIN public.orders o ON o.id=t.linked_order_id
  ) commerce ON true
  LEFT JOIN LATERAL (
    WITH latest_retryable_failure AS (
      SELECT a.*,row_number() OVER (
        PARTITION BY a.channel ORDER BY a.attempt_ordinal DESC,a.created_at DESC,a.id DESC
      ) AS channel_rank
      FROM public.brand_offering_invite_delivery_attempts a WHERE a.invite_id=invite.id
    ) SELECT
      bool_or(a.provider_accepted_at IS NOT NULL OR a.status IN ('sent','delivered')) AS accepted,
      bool_or(a.status IN ('queued','sending') AND a.provider_accepted_at IS NULL) AS has_inflight,
      bool_or(a.status='failed') AS has_failure,
      bool_and(a.status='suppressed') AS all_policy_blocked,
      bool_or(a.channel_rank=1 AND a.status='failed' AND a.is_retryable) AS retryable,
      max(COALESCE(a.delivered_at,a.sent_at,a.provider_accepted_at,a.failed_at,a.queued_at,a.created_at)) AS activity_at,
      max(COALESCE(a.delivered_at,a.sent_at,a.provider_accepted_at)) AS last_contact_at,
      max(COALESCE(a.delivered_at,a.sent_at,a.provider_accepted_at)) FILTER (
        WHERE a.attempt_kind='reminder'
          AND (a.provider_accepted_at IS NOT NULL OR a.status IN ('sent','delivered'))
      ) AS last_reminder_at,
      jsonb_agg(jsonb_build_object(
        'channel',a.channel,'status',a.status,
        'providerAccepted',(a.provider_accepted_at IS NOT NULL OR a.status IN ('sent','delivered')),
        'retryable',a.is_retryable,'reason',a.safe_reason_code,
        'occurredAt',COALESCE(a.delivered_at,a.sent_at,a.provider_accepted_at,a.failed_at,a.queued_at,a.created_at)
      ) ORDER BY a.created_at DESC,a.id DESC) AS attempts
    FROM latest_retryable_failure a
  ) delivery ON true
  LEFT JOIN LATERAL (
    SELECT c.normalized_value AS contact_label
    FROM public.brand_person_contact_methods c
    WHERE c.brand_person_id=p.id AND c.record_state='active'
      AND c.provenance_scope='brand_owned' AND c.is_exportable
    ORDER BY c.is_primary DESC,c.created_at,c.id LIMIT 1
  ) contact ON true
), classified AS (
  SELECT x.*,
    CASE
      WHEN x.active_tickets>0 THEN 'bought_ticket'
      WHEN x.rsvp_status='going' AND x.approval_status='approved' THEN 'going'
      WHEN x.rsvp_status='going' AND x.approval_status='pending' THEN 'awaiting_approval'
      WHEN x.approval_status='denied' THEN 'denied'
      WHEN x.rsvp_status='waitlisted' THEN 'waitlisted'
      WHEN x.rsvp_status='maybe' THEN 'maybe'
      WHEN x.rsvp_status='not_going' THEN 'declined'
      WHEN x.has_refund THEN 'refunded'
      WHEN x.has_cancel THEN 'cancelled'
      WHEN x.has_transfer THEN 'transferred'
      WHEN x.invite_record_status='removed' THEN 'removed'
      WHEN x.accepted THEN 'not_responded'
      WHEN x.invite_id IS NOT NULL AND x.has_inflight THEN 'sending'
      WHEN x.invite_id IS NOT NULL AND x.has_failure THEN 'invite_failed'
      WHEN x.invite_id IS NOT NULL AND x.all_policy_blocked THEN 'suppressed_or_skipped'
      WHEN x.invite_id IS NOT NULL THEN 'not_sent'
      WHEN x.rsvp_id IS NOT NULL THEN 'existing_rsvp'
      WHEN x.has_buyer THEN 'existing_buyer'
      ELSE 'unlinked_guest'
    END AS primary_status,
    CASE
      WHEN x.invite_record_status='removed' THEN 'removed'
      WHEN x.accepted THEN 'invited'
      WHEN x.has_inflight THEN 'sending'
      WHEN x.has_failure THEN 'failed'
      WHEN x.all_policy_blocked THEN 'suppressed_or_skipped'
      WHEN x.invite_id IS NOT NULL THEN 'not_sent'
      ELSE 'none'
    END AS invitation_status
  FROM projected x
), canonical_json AS (
  SELECT jsonb_build_object(
    'rosterKey',c.roster_key,'personId',c.person_id,'displayName',c.display_name,
    'avatarUrl',c.avatar_url,'contactLabel',c.contact_label,
    'primaryStatus',c.primary_status,'invitationStatus',c.invitation_status,
    'invitationLabel',NULL,'attempts',c.attempts,
    'party',jsonb_build_object('size',GREATEST(1,c.rsvp_party_size,c.active_tickets+c.refunded_tickets+c.transferred_tickets),
      'activeTickets',c.active_tickets,'refundedTickets',c.refunded_tickets,
      'transferredTickets',c.transferred_tickets,'checkedIn',c.checked_in),
    'rsvpId',c.rsvp_id,'rsvpStatus',c.rsvp_status,'rsvpApprovalStatus',c.approval_status,
    'orderIds',to_jsonb(c.order_ids),
    'latestActivityAt',COALESCE(c.activity_at,now()),'checkedIn',c.checked_in>0,
    'canRemind',c.primary_status IN ('not_responded','maybe')
      AND (c.last_reminder_at IS NULL OR c.last_reminder_at<=now()-interval '24 hours'),
    'canRetry',COALESCE(c.retryable,false),
    'canApprove',c.primary_status='awaiting_approval','canDeny',c.primary_status='awaiting_approval',
    'isExportable',c.person_id IS NOT NULL,
    'guestList',(c.active_tickets>0 AND c.comp_active_tickets=c.active_tickets),
    'viaLinkLabel',(SELECT l.label FROM public.orders o JOIN public.ticket_type_links l ON l.id=o.ticket_link_id WHERE o.id=ANY(c.order_ids) ORDER BY o.created_at LIMIT 1)
  ) AS row_data FROM classified c
), unlinked_rsvps AS (
  SELECT jsonb_build_object(
    'rosterKey','rsvp:'||r.id::text,'personId',NULL,'displayName',COALESCE(NULLIF(btrim(r.guest_name),''),'Unlinked guest'),
    'avatarUrl',NULL,'contactLabel',NULL,
    'primaryStatus','unlinked_guest','invitationStatus','none','invitationLabel',NULL,'attempts','[]'::jsonb,
    'party',jsonb_build_object('size',1+r.plus_count,'activeTickets',0,'refundedTickets',0,'transferredTickets',0,
      'checkedIn',(CASE WHEN r.checked_in_at IS NOT NULL THEN 1 ELSE 0 END)+(SELECT count(*) FROM public.event_rsvp_guests g WHERE g.rsvp_id=r.id AND g.checked_in_at IS NOT NULL)),
    'rsvpId',r.id,'rsvpStatus',r.rsvp_status,'rsvpApprovalStatus',r.approval_status,
    'orderIds','[]'::jsonb,'latestActivityAt',r.updated_at,
    'checkedIn',(r.checked_in_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.event_rsvp_guests g WHERE g.rsvp_id=r.id AND g.checked_in_at IS NOT NULL)),
    'canRemind',false,'canRetry',false,'canApprove',false,'canDeny',false,'isExportable',false
  ) AS row_data
  FROM public.event_rsvps r WHERE r.event_id=p_event_id AND NOT EXISTS (
    SELECT 1 FROM public.brand_person_source_links l
    WHERE l.source_kind='event_rsvp' AND l.source_id=r.id AND l.detached_at IS NULL
  )
), unlinked_orders AS (
  SELECT jsonb_build_object(
    -- #3281 roster parity: a door sale with no name is a walk-up (as the
    -- legacy guests screen says), and an unlinked order reads its commerce
    -- truth like a linked person does (the same ladder, first match wins).
    'rosterKey','order:'||o.id::text,'personId',NULL,'displayName',COALESCE(NULLIF(btrim(o.buyer_name),''),
      CASE WHEN o.door_payment_method IS NOT NULL THEN 'Walk-up' ELSE 'Unlinked guest' END),
    'avatarUrl',NULL,'contactLabel',NULL,'primaryStatus',CASE
      WHEN count(t.id) FILTER (WHERE o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used'))>0 THEN 'bought_ticket'
      WHEN o.payment_status IN ('refunded','partial_refund') OR COALESCE(bool_or(t.status='refunded'),false) THEN 'refunded'
      WHEN o.payment_status='cancelled' OR COALESCE(bool_or(t.status='void'),false) THEN 'cancelled'
      WHEN COALESCE(bool_or(t.status='transferred'),false) THEN 'transferred'
      ELSE 'unlinked_guest' END,'invitationStatus','none',
    'invitationLabel',NULL,'attempts','[]'::jsonb,
    -- #3281 roster parity: a ticket on a refunded order is never checked in.
    'party',jsonb_build_object('size',GREATEST(1,count(t.id)),'activeTickets',count(t.id) FILTER (WHERE o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used')),
      'refundedTickets',count(t.id) FILTER (WHERE t.status='refunded'),'transferredTickets',count(t.id) FILTER (WHERE t.status='transferred'),
      'checkedIn',count(t.id) FILTER (WHERE (t.status='used' OR t.used_at IS NOT NULL)
        AND o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used','transferred'))),
    'rsvpId',NULL,'rsvpStatus',NULL,'rsvpApprovalStatus',NULL,
    'orderIds',jsonb_build_array(o.id),'latestActivityAt',o.updated_at,
    'checkedIn',COALESCE(bool_or((t.status='used' OR t.used_at IS NOT NULL)
      AND o.payment_status IN ('paid','partial_refund') AND t.status IN ('valid','used','transferred')),false),
    'canRemind',false,'canRetry',false,'canApprove',false,'canDeny',false,'isExportable',false,
    'guestList',o.source='comp',
    'viaLinkLabel',(SELECT l.label FROM public.ticket_type_links l WHERE l.id=o.ticket_link_id)
  ) AS row_data
  FROM public.orders o LEFT JOIN public.tickets t ON t.order_id=o.id
  WHERE o.event_id=p_event_id AND NOT EXISTS (
    SELECT 1 FROM public.brand_person_source_links l
    WHERE l.detached_at IS NULL AND l.source_kind='order' AND l.source_id=o.id
  ) GROUP BY o.id
)
SELECT row_data FROM canonical_json
UNION ALL SELECT row_data FROM unlinked_rsvps
UNION ALL SELECT row_data FROM unlinked_orders
$function$;

-- ---------------------------------------------------------------------------
-- 3. biz_guest_roster_list: payment methods, event days, the day filter, guests and per-day counts.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_guest_roster_list(p_event_id uuid, p_filter text DEFAULT 'all'::text, p_search text DEFAULT NULL::text, p_sort text DEFAULT 'action_priority'::text, p_cursor jsonb DEFAULT NULL::jsonb, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_brand uuid; v_rollout jsonb; v_search text; v_rows jsonb; v_all jsonb;
  v_count integer; v_rank integer; v_watermark bigint; v_query_hash text; v_last jsonb;
  v_cursor_rank integer; v_cursor_name text; v_cursor_activity timestamptz; v_cursor_key text;
  v_booked_query jsonb; v_tz text; -- #3281 item 7
  v_filter text; v_day uuid; -- #3281 roster parity
BEGIN
  SELECT e.brand_id INTO v_brand FROM public.events e WHERE e.id=p_event_id AND e.deleted_at IS NULL;
  IF auth.uid() IS NULL OR v_brand IS NULL THEN
    RAISE EXCEPTION 'guest_roster_forbidden' USING ERRCODE='42501';
  END IF;
  v_rank:=public.biz_brand_effective_rank(v_brand,auth.uid());
  IF v_rank<public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'guest_roster_forbidden' USING ERRCODE='42501';
  END IF;
  v_rollout:=public.biz_guest_roster_rollout(v_brand);
  IF NOT COALESCE((v_rollout->>'readEnabled')::boolean,false) THEN
    RAISE EXCEPTION 'guest_roster_disabled' USING ERRCODE='42501';
  END IF;
  -- #3281 roster parity: p_filter may name one day of a multi-day event as
  -- '<filter>|day=<event_dates.id>'. The day joins queryHash with the rest of
  -- p_filter, so a cursor never crosses days.
  v_filter:=p_filter;
  IF strpos(COALESCE(p_filter,''),'|')>0 THEN
    IF p_filter!~'^[a-z_]+\|day=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'guest_roster_filter_invalid' USING ERRCODE='22023';
    END IF;
    v_filter:=split_part(p_filter,'|',1);
    v_day:=substring(p_filter FROM 'day=(.*)$')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.id=v_day AND d.event_id=p_event_id) THEN
      RAISE EXCEPTION 'guest_roster_filter_invalid' USING ERRCODE='22023';
    END IF;
  END IF;
  IF v_filter NOT IN ('all','rsvpd','ticketed','not_yet','suppressed','needs_attention','no_response','confirmed',
    'checked_in','not_checked_in','delivery_failed','removed','going','maybe','awaiting_approval','waitlisted',
    'declined','denied','bought_ticket','refunded','cancelled','transferred')
    OR p_sort NOT IN ('action_priority','name_asc','name_desc','recent_first','booked_start') -- #3281 item 7
    OR p_limit NOT BETWEEN 1 AND 100
    OR (p_cursor IS NOT NULL AND (jsonb_typeof(p_cursor)<>'object'
      OR public.issue_1770_json_keys(p_cursor)<>
        ARRAY['activityAt','name','queryHash','rank','rosterKey','signature','watermark']::text[])) THEN
    RAISE EXCEPTION 'guest_roster_filter_invalid' USING ERRCODE='22023';
  END IF;
  v_search:=lower(regexp_replace(btrim(COALESCE(p_search,'')),'\s+',' ','g'));
  IF length(v_search)>200 OR v_search~E'[\\x00-\\x1F\\x7F]' THEN RAISE EXCEPTION 'guest_roster_search_invalid' USING ERRCODE='22023'; END IF;
  -- #3281 item 7: a search shaped like a booked time or date ("7:30 pm",
  -- "dec 10") also finds the guests booked then, in the offering's own zone.
  v_booked_query:=public.issue_3281_booked_start_query(v_search);
  IF v_booked_query IS NOT NULL THEN v_tz:=public.issue_3281_offering_time_zone(p_event_id); END IF;
  v_query_hash:=encode(extensions.digest(convert_to(
    p_event_id::text||':'||p_filter||':'||v_search||':'||p_sort
    -- #3281 cursor zone: a booked-time search depends on the offering's zone,
    -- so a zone edit makes its cursor stale; every other search hashes as before.
    ||CASE WHEN v_tz IS NOT NULL THEN ':tz:'||v_tz ELSE '' END,'UTF8'
  ),'sha256'),'hex');
  SELECT COALESCE(max(id),0) INTO v_watermark FROM public.guest_roster_change_events
  WHERE event_id=p_event_id;
  BEGIN
    IF p_cursor IS NOT NULL AND (
      (p_cursor->>'watermark')::bigint<>v_watermark
      OR p_cursor->>'queryHash'<>v_query_hash
    ) THEN RAISE EXCEPTION 'guest_roster_cursor_stale' USING ERRCODE='PT409'; END IF;
    IF p_cursor IS NOT NULL THEN
      v_cursor_rank:=(p_cursor->>'rank')::integer;
      v_cursor_name:=p_cursor->>'name';
      v_cursor_activity:=(p_cursor->>'activityAt')::timestamptz;
      v_cursor_key:=p_cursor->>'rosterKey';
      IF v_cursor_name IS NULL OR v_cursor_key IS NULL OR v_cursor_activity IS NULL
         OR v_cursor_rank NOT BETWEEN 0 AND 9 THEN
        RAISE EXCEPTION 'guest_roster_filter_invalid' USING ERRCODE='22023';
      END IF;
    END IF;
  EXCEPTION WHEN serialization_failure OR SQLSTATE 'PT409' THEN RAISE;
    WHEN OTHERS THEN RAISE EXCEPTION 'guest_roster_filter_invalid' USING ERRCODE='22023';
  END;
  IF p_cursor IS NOT NULL AND p_cursor->>'signature' IS DISTINCT FROM public.biz_guest_roster_cursor_signature(
    v_query_hash,v_watermark,v_cursor_rank,v_cursor_name,v_cursor_activity,v_cursor_key
  ) THEN
    RAISE EXCEPTION 'guest_roster_cursor_forged' USING ERRCODE='22023';
  END IF;
  WITH all_rows AS MATERIALIZED (SELECT row_data r FROM public.biz_guest_roster_project(p_event_id)),
  -- #3281 item 7: each row's booked starts, from its paid orders only (a
  -- refunded order's start never sorts or matches), read once for the event.
  booked AS (
    SELECT o.id::text AS order_id,o.booked_start_at AS start_at FROM public.orders o
    WHERE o.event_id=p_event_id AND o.booked_start_at IS NOT NULL
      AND o.payment_status IN ('paid','partial_refund')
  ), row_starts AS MATERIALIZED (
    SELECT a.r->>'rosterKey' AS roster_key,array_agg(DISTINCT b.start_at ORDER BY b.start_at) AS starts
    FROM all_rows a CROSS JOIN LATERAL jsonb_array_elements_text(a.r->'orderIds') x(order_id)
    JOIN booked b ON b.order_id=lower(x.order_id)
    GROUP BY a.r->>'rosterKey'
  ),
  -- #3281 roster parity: each row's door payment methods and the event days
  -- its passes are for, from its orders (door sales included: since #3281's
  -- door active date a door pass names its day). A row whose passes name no
  -- day, or that has no order, is on every day (the legacy rule).
  row_orders AS MATERIALIZED (
    SELECT a.r->>'rosterKey' AS roster_key,f.door_method,f.day_ids
    FROM all_rows a CROSS JOIN LATERAL jsonb_array_elements_text(a.r->'orderIds') x(order_id)
    JOIN public.issue_3281_roster_order_facts(p_event_id) f ON f.order_id=lower(x.order_id)
  ), row_days AS (
    SELECT o.roster_key,array_agg(DISTINCT d ORDER BY d) AS day_ids
    FROM row_orders o CROSS JOIN LATERAL unnest(o.day_ids) d
    GROUP BY o.roster_key
  ), row_facts AS MATERIALIZED (
    SELECT o.roster_key,
      array_agg(DISTINCT o.door_method ORDER BY o.door_method) FILTER (WHERE o.door_method IS NOT NULL) AS methods,
      max(rd.day_ids) AS day_ids
    FROM row_orders o LEFT JOIN row_days rd ON rd.roster_key=o.roster_key GROUP BY o.roster_key
  ),
  filtered AS (
    SELECT r,rs.starts,rf.methods,rf.day_ids FROM all_rows LEFT JOIN row_starts rs ON rs.roster_key=all_rows.r->>'rosterKey'
      LEFT JOIN row_facts rf ON rf.roster_key=all_rows.r->>'rosterKey' WHERE
      (v_day IS NULL OR COALESCE(cardinality(rf.day_ids),0)=0 OR v_day=ANY(rf.day_ids)) AND
      (v_search='' OR strpos(lower(r->>'displayName'),v_search)>0
        OR strpos(lower(COALESCE(r->>'contactLabel','')),v_search)>0
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(r->'orderIds') order_id WHERE lower(order_id)=v_search)
        OR EXISTS (
          SELECT 1 FROM public.brand_person_contact_methods contact
          WHERE contact.brand_person_id=(r->>'personId')::uuid
            AND contact.record_state='active' AND contact.provenance_scope='brand_owned'
            AND contact.is_exportable AND strpos(lower(contact.normalized_value),v_search)>0
        )
        OR (v_booked_query IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(rs.starts) s(start_at)
          WHERE public.issue_3281_booked_start_matches(s.start_at,v_tz,v_booked_query))))
      AND CASE v_filter
        WHEN 'all' THEN true WHEN 'no_response' THEN r->>'primaryStatus'='not_responded'
        WHEN 'confirmed' THEN r->>'primaryStatus' IN ('bought_ticket','going')
        WHEN 'needs_attention' THEN (r->>'canRetry')::boolean OR r->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')
        WHEN 'not_yet' THEN r->>'primaryStatus' IN ('not_responded','not_sent','sending','invite_failed','suppressed_or_skipped')
        WHEN 'delivery_failed' THEN r->>'invitationStatus'='failed'
        WHEN 'suppressed' THEN r->>'invitationStatus'='suppressed_or_skipped'
        WHEN 'checked_in' THEN (r->>'checkedIn')::boolean
        WHEN 'not_checked_in' THEN NOT (r->>'checkedIn')::boolean
        WHEN 'rsvpd' THEN r->>'rsvpId' IS NOT NULL
        WHEN 'ticketed' THEN (r->'party'->>'activeTickets')::integer>0
        ELSE r->>'primaryStatus'=v_filter END
  ), enriched AS (
    SELECT r,starts,methods,day_ids,
      COALESCE(starts[1],'infinity'::timestamptz) AS sort_booked,
      CASE WHEN (r->>'canRetry')::boolean THEN 0 ELSE CASE r->>'primaryStatus' WHEN 'invite_failed' THEN 0 WHEN 'awaiting_approval' THEN 1
        WHEN 'not_responded' THEN 2 WHEN 'waitlisted' THEN 3 ELSE 9 END END AS sort_rank,
      lower(r->>'displayName') AS sort_name,
      (r->>'latestActivityAt')::timestamptz AS sort_activity,
      r->>'rosterKey' AS sort_key
    FROM filtered
  ), after_cursor AS (
    SELECT * FROM enriched e WHERE p_cursor IS NULL OR CASE p_sort
      WHEN 'action_priority' THEN (e.sort_rank,e.sort_name,e.sort_key)>(v_cursor_rank,v_cursor_name,v_cursor_key)
      WHEN 'name_asc' THEN (e.sort_name,e.sort_key)>(v_cursor_name,v_cursor_key)
      WHEN 'name_desc' THEN e.sort_name<v_cursor_name OR (e.sort_name=v_cursor_name AND e.sort_key>v_cursor_key)
      WHEN 'recent_first' THEN e.sort_activity<v_cursor_activity OR (e.sort_activity=v_cursor_activity AND e.sort_key>v_cursor_key)
      WHEN 'booked_start' THEN (e.sort_booked,e.sort_name,e.sort_key)>(v_cursor_activity,v_cursor_name,v_cursor_key)
      ELSE false END
  ), page_rows AS (
    SELECT * FROM after_cursor ORDER BY
      CASE WHEN p_sort='action_priority' THEN sort_rank END,
      CASE WHEN p_sort='recent_first' THEN sort_activity END DESC,
      CASE WHEN p_sort='booked_start' THEN sort_booked END,
      CASE WHEN p_sort IN ('action_priority','name_asc','booked_start') THEN sort_name END,
      CASE WHEN p_sort='name_desc' THEN sort_name END DESC,
      sort_key LIMIT p_limit
  )
  SELECT
    COALESCE((SELECT jsonb_agg(
      CASE WHEN COALESCE((v_rollout->>'singleActionsEnabled')::boolean,false)
        THEN r||jsonb_build_object('bookedStarts',COALESCE(to_jsonb(starts),'[]'::jsonb),
          'paymentMethods',COALESCE(to_jsonb(methods),'[]'::jsonb),'eventDateIds',COALESCE(to_jsonb(day_ids),'[]'::jsonb))
        ELSE r||jsonb_build_object('bookedStarts',COALESCE(to_jsonb(starts),'[]'::jsonb),
          'paymentMethods',COALESCE(to_jsonb(methods),'[]'::jsonb),'eventDateIds',COALESCE(to_jsonb(day_ids),'[]'::jsonb))
          ||jsonb_build_object('canRemind',false,'canRetry',false,'canApprove',false,'canDeny',false) END
      ORDER BY CASE WHEN p_sort='action_priority' THEN sort_rank END,
        CASE WHEN p_sort='recent_first' THEN sort_activity END DESC,
        CASE WHEN p_sort='booked_start' THEN sort_booked END,
        CASE WHEN p_sort IN ('action_priority','name_asc','booked_start') THEN sort_name END,
        CASE WHEN p_sort='name_desc' THEN sort_name END DESC,sort_key
    ) FROM page_rows),'[]'::jsonb),
    COALESCE((SELECT jsonb_agg(r) FROM all_rows),'[]'::jsonb),
    (SELECT count(*) FROM all_rows)
  INTO v_rows,v_all,v_count;
  IF jsonb_array_length(v_rows)>0 THEN v_last:=v_rows->(jsonb_array_length(v_rows)-1); END IF;
  RETURN jsonb_build_object('rows',v_rows,'summary',jsonb_build_object(
    'all',v_count,
    'notResponded',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'primaryStatus'='not_responded'),
    'confirmed',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'primaryStatus' IN ('bought_ticket','going')),
    'needsAttention',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE (x->>'canRetry')::boolean OR x->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')),
    'invited',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'invitationStatus'='invited'),
    'notSent',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'invitationStatus'='not_sent'),
    'sending',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'invitationStatus'='sending'),
    'inviteFailed',(SELECT count(*) FROM jsonb_array_elements(v_all) x WHERE x->>'invitationStatus'='failed'),
    'watermark',v_watermark,
    -- #3281 roster parity: the guest-count rule (#4830). A guest is a live
    -- ticket (valid, used or transferred) on a paid or partly refunded order
    -- of any kind; a door sale counts once, through its order. 'guests' is
    -- the event's total, 'days' the same per event day (a ticket that names
    -- no day counts on every day).
    -- A ticket admits admits_count people when set (a group ticket), else one,
    -- exactly as the Host's eventGuestCount (#4830) counts them.
    'guests',(SELECT COALESCE(sum(CASE WHEN t.admits_count>0 THEN t.admits_count ELSE 1 END),0)
        FROM public.tickets t JOIN public.orders o ON o.id=t.order_id
        WHERE t.event_id=p_event_id AND o.payment_status IN ('paid','partial_refund')
          AND t.status IN ('valid','used','transferred')),
    'days',(SELECT COALESCE(jsonb_object_agg(d.id,(
        SELECT COALESCE(sum(CASE WHEN t.admits_count>0 THEN t.admits_count ELSE 1 END),0)
        FROM public.tickets t JOIN public.orders o ON o.id=t.order_id
        WHERE t.event_id=p_event_id AND o.payment_status IN ('paid','partial_refund')
          AND t.status IN ('valid','used','transferred')
          AND (NOT EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id=t.id)
            OR EXISTS (SELECT 1 FROM public.ticket_event_dates x WHERE x.ticket_id=t.id AND x.event_date_id=d.id)))),'{}'::jsonb)
      FROM public.event_dates d WHERE d.event_id=p_event_id),
    'generatedAt',now()),'nextCursor',CASE WHEN jsonb_array_length(v_rows)=p_limit
      THEN jsonb_build_object(
        'rank',CASE WHEN (v_last->>'canRetry')::boolean THEN 0 ELSE CASE v_last->>'primaryStatus' WHEN 'invite_failed' THEN 0 WHEN 'awaiting_approval' THEN 1
          WHEN 'not_responded' THEN 2 WHEN 'waitlisted' THEN 3 ELSE 9 END END,
        'name',lower(v_last->>'displayName'),'activityAt',CASE WHEN p_sort='booked_start'
          THEN COALESCE(v_last->'bookedStarts'->>0,'infinity') ELSE v_last->>'latestActivityAt' END,
        'rosterKey',v_last->>'rosterKey','queryHash',v_query_hash,'watermark',v_watermark,
        'signature',public.biz_guest_roster_cursor_signature(
          v_query_hash,v_watermark,
          CASE WHEN (v_last->>'canRetry')::boolean THEN 0 ELSE CASE v_last->>'primaryStatus' WHEN 'invite_failed' THEN 0 WHEN 'awaiting_approval' THEN 1
            WHEN 'not_responded' THEN 2 WHEN 'waitlisted' THEN 3 ELSE 9 END END,
          lower(v_last->>'displayName'),CASE WHEN p_sort='booked_start'
            THEN COALESCE(v_last->'bookedStarts'->>0,'infinity')::timestamptz
            ELSE (v_last->>'latestActivityAt')::timestamptz END,v_last->>'rosterKey')
      ) ELSE NULL END,
    'staleAfter',now()+interval '30 seconds',
    'canBulkActions',COALESCE((v_rollout->>'bulkActionsEnabled')::boolean,false),
    'canExport',COALESCE((v_rollout->>'exportEnabled')::boolean,false)
      AND v_rank>=public.biz_role_rank('brand_admin'));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. The roster export rows: everyone matched, the columns the worker writes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_offering_guest_roster_export_rows(p_job_id uuid)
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
    'lastActivityAt',m.row_data->'latestActivityAt'
  ) FROM matched m
  ORDER BY
    CASE WHEN v_job.filter_json->>'sort'='action_priority' THEN
      CASE m.row_data->>'primaryStatus'
        WHEN 'invite_failed' THEN 1 WHEN 'awaiting_approval' THEN 2 WHEN 'waitlisted' THEN 3
        WHEN 'not_responded' THEN 4 ELSE 5 END END,
    CASE WHEN v_job.filter_json->>'sort'='recent_first' THEN m.row_data->>'latestActivityAt' END DESC NULLS LAST,
    CASE WHEN v_job.filter_json->>'sort'='booked_start' THEN COALESCE(m.starts[1],'infinity'::timestamptz) END,
    CASE WHEN v_job.filter_json->>'sort' IN ('action_priority','name_asc','booked_start') THEN lower(m.row_data->>'displayName') END,
    CASE WHEN v_job.filter_json->>'sort'='name_desc' THEN lower(m.row_data->>'displayName') END DESC,
    m.roster_key;
END;
$function$
;

-- ---------------------------------------------------------------------------
-- 5. The Guests footer (#4830): the guest-count rule.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4830_event_guest_capacity(p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_per_occurrence boolean;
  v_out jsonb;
BEGIN
  IF NOT public.biz_can_manage_orders_for_event(p_event_id, auth.uid()) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  v_per_occurrence := COALESCE(
    (public.issue_3313_event_day_choice(p_event_id) ->> 'perOccurrenceCapacity')::boolean, false);
  SELECT jsonb_build_object(
    -- #3281 roster parity: people, as the Host's eventGuestCount counts them
    -- (a ticket admits admits_count when set, else one).
    'guests', COALESCE(sum(CASE WHEN tk.admits_count > 0 THEN tk.admits_count ELSE 1 END), 0),
    'places_used', COALESCE(count(tk.id) FILTER (WHERE NOT tk.outside_capacity), 0),
    'free_outside_capacity', COALESCE(count(tk.id) FILTER (WHERE tk.outside_capacity), 0),
    'free_total', COALESCE(count(tk.id) FILTER (WHERE fl.id IS NOT NULL), 0))
    INTO v_out
    FROM public.ticket_types tt
    JOIN public.tickets tk
      ON tk.ticket_type_id = tt.id AND tk.status IN ('valid','used','transferred')
    -- #3281 roster parity: the guest-count rule (#4830) -- a live ticket counts
    -- only on a paid or partly refunded order, so a refunded door sale whose
    -- tickets were left valid is never a guest or a place used.
    JOIN public.orders guest_order
      ON guest_order.id = tk.order_id AND guest_order.payment_status IN ('paid','partial_refund')
    LEFT JOIN public.order_line_items fl
      ON fl.id = tk.order_line_item_id AND fl.free_with_line_item_id IS NOT NULL
   WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL;
  RETURN v_out || jsonb_build_object('places_total', (
    SELECT CASE
      WHEN v_per_occurrence OR count(*) = 0
        OR bool_or(COALESCE(tt.is_unlimited, false) OR tt.quantity_total IS NULL
                   OR tt.valid_occurrence_keys IS NOT NULL)
      THEN NULL ELSE sum(tt.quantity_total)::integer END
      FROM public.ticket_types tt
     WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL));
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Export jobs: a day on the roster filter, and the omitted count back to the Host.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_export_brand_people(p_scope text, p_event_id uuid DEFAULT NULL::uuid, p_filter text DEFAULT 'all'::text, p_search text DEFAULT NULL::text, p_sort text DEFAULT 'action_priority'::text, p_filter_snapshot jsonb DEFAULT '{}'::jsonb, p_client_request_id uuid DEFAULT gen_random_uuid(), p_brand_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_brand uuid; v_actor uuid:=auth.uid(); v_job public.brand_people_export_jobs%ROWTYPE;
  v_snapshot jsonb; v_hash text; v_search text;
  v_filter text; v_day uuid; -- #3281 roster parity
BEGIN
  -- #3281 roster parity: the guest roster export follows the day chip, sent
  -- as '<filter>|day=<event_dates.id>' like biz_guest_roster_list. The whole
  -- string is the job's filter, so the day is part of its hash and snapshot.
  v_filter:=p_filter;
  IF p_scope='offering_guest_roster' AND strpos(COALESCE(p_filter,''),'|')>0 THEN
    IF p_filter!~'^[a-z_]+\|day=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'export_filter_invalid' USING ERRCODE='22023';
    END IF;
    v_filter:=split_part(p_filter,'|',1);
    v_day:=substring(p_filter FROM 'day=(.*)$')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.id=v_day AND d.event_id=p_event_id) THEN
      RAISE EXCEPTION 'export_filter_invalid' USING ERRCODE='22023';
    END IF;
  END IF;
  v_search:=lower(regexp_replace(btrim(COALESCE(p_search,'')),'[[:space:]]+',' ','g'));
  IF p_scope IS NULL OR p_filter IS NULL OR p_sort IS NULL
     OR p_scope NOT IN ('brand_book','offering_guest_roster')
     OR (p_scope='brand_book' AND (p_brand_id IS NULL OR p_event_id IS NOT NULL
       OR p_filter NOT IN ('all','reachable','suppressed')))
     OR (p_scope='offering_guest_roster' AND (p_event_id IS NULL OR p_brand_id IS NOT NULL
       OR v_filter NOT IN ('all','rsvpd','ticketed','not_yet','suppressed','needs_attention',
       'no_response','confirmed','checked_in','not_checked_in','delivery_failed','removed',
       'going','maybe','awaiting_approval','waitlisted','declined','denied','bought_ticket',
       'refunded','cancelled','transferred')))
     OR p_sort NOT IN ('action_priority','name_asc','name_desc','recent_first','booked_start')
     OR (p_sort='booked_start' AND p_scope<>'offering_guest_roster') -- #3281 item 7
     OR length(v_search)>200 OR v_search~E'[\\x00-\\x1F\\x7F]'
     OR p_filter_snapshot IS NULL OR jsonb_typeof(p_filter_snapshot)<>'object'
     OR p_filter_snapshot<>'{}'::jsonb THEN
    RAISE EXCEPTION 'export_filter_invalid' USING ERRCODE='22023';
  END IF;

  IF p_scope='offering_guest_roster' THEN
    SELECT brand_id INTO v_brand FROM public.events WHERE id=p_event_id AND deleted_at IS NULL;
  ELSE
    SELECT b.id INTO v_brand FROM public.brands b WHERE b.id=p_brand_id AND b.deleted_at IS NULL;
  END IF;
  IF v_actor IS NULL OR v_brand IS NULL
     OR public.biz_brand_effective_rank(v_brand,v_actor)<public.biz_role_rank('brand_admin') THEN
    RAISE EXCEPTION 'brand_people_export_forbidden' USING ERRCODE='42501';
  END IF;
  IF p_scope='offering_guest_roster'
     AND NOT COALESCE((public.biz_guest_roster_rollout(v_brand)->>'exportEnabled')::boolean,false) THEN
    RAISE EXCEPTION 'guest_roster_export_disabled' USING ERRCODE='42501';
  END IF;

  v_snapshot:=jsonb_build_object('filter',p_filter,'search',v_search,'sort',p_sort);
  v_hash:=encode(extensions.digest(convert_to(v_snapshot::text,'UTF8'),'sha256'),'hex');
  SELECT * INTO v_job FROM public.brand_people_export_jobs
  WHERE brand_id=v_brand AND client_request_id=p_client_request_id;
  IF FOUND THEN
    IF v_job.filter_hash<>v_hash OR v_job.export_kind<>p_scope
       OR v_job.scope_id IS DISTINCT FROM p_event_id THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505';
    END IF;
  ELSE
    INSERT INTO public.brand_people_export_jobs(
      brand_id,export_kind,scope_id,filter_json,filter_hash,client_request_id,requested_by
    ) VALUES(v_brand,p_scope,p_event_id,v_snapshot,v_hash,p_client_request_id,v_actor)
    RETURNING * INTO v_job;
  END IF;
  RETURN jsonb_build_object('jobId',v_job.id,'status',v_job.status,'exportableCount',v_job.row_count,
    'omittedPersonCount',v_job.omitted_person_count,'omittedFieldCount',v_job.omitted_field_count,
    'result',CASE WHEN v_job.status='ready' THEN jsonb_build_object(
      'fileName',regexp_replace(v_job.storage_path,'^.*/',''),'expiresAt',v_job.expires_at
    ) ELSE NULL END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.biz_get_brand_people_export_job(p_job_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_job public.brand_people_export_jobs%ROWTYPE; v_actor uuid:=auth.uid();
BEGIN
  SELECT * INTO v_job FROM public.brand_people_export_jobs WHERE id=p_job_id;
  IF NOT FOUND OR v_actor IS NULL OR public.biz_brand_effective_rank(v_job.brand_id,v_actor)<public.biz_role_rank('brand_admin') THEN
    RAISE EXCEPTION 'brand_people_export_forbidden' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object(
    'jobId',v_job.id,
    'status',v_job.status,
    'result',CASE WHEN v_job.status='ready' AND v_job.expires_at>now() THEN jsonb_build_object(
      'fileName',regexp_replace(v_job.storage_path,'^.*/',''),
      'expiresAt',v_job.expires_at
    ) ELSE NULL END,
    'safeErrorCode',v_job.safe_error_code,
    -- #3281 roster parity: how many people the file leaves out, so the Host
    -- never presents a short file as complete. NULL until the file is built.
    'omittedPersonCount',CASE WHEN v_job.status='ready' THEN v_job.omitted_person_count END
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 7. The worker's omitted count: the job's matched roster rows that are not
--    in the file. 0 only when nobody is left out (decision 1a includes
--    everyone, without contact details for guests with no record).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_3281_roster_export_omitted(p_job_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_matched integer; v_exported integer;
BEGIN
  SELECT count(*) INTO v_matched FROM public.issue_3281_roster_export_matches(p_job_id);
  SELECT count(*) INTO v_exported FROM public.biz_offering_guest_roster_export_rows(p_job_id);
  RETURN GREATEST(v_matched-v_exported,0);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_roster_export_omitted(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_roster_export_omitted(uuid) TO service_role;

DO $postcondition$
DECLARE v_caller regprocedure; v_helper regprocedure;
  v_list text:=pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure);
BEGIN
  FOREACH v_caller IN ARRAY ARRAY['public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)',
      'public.biz_offering_guest_roster_export_rows(uuid)']::regprocedure[] LOOP
    FOREACH v_helper IN ARRAY ARRAY['public.issue_3281_roster_order_facts(uuid)',
        'public.issue_3281_roster_day_labels(uuid)','public.issue_3281_roster_export_matches(uuid)']::regprocedure[] LOOP
      IF NOT has_function_privilege((SELECT p.proowner FROM pg_proc p WHERE p.oid=v_caller),v_helper,'EXECUTE') THEN
        RAISE EXCEPTION 'issue #3281 roster parity postcondition failed: the owner of % cannot run %',v_caller,v_helper;
      END IF;
      IF has_function_privilege('authenticated',v_helper,'EXECUTE') OR has_function_privilege('anon',v_helper,'EXECUTE')
         OR has_function_privilege('service_role',v_helper,'EXECUTE') THEN
        RAISE EXCEPTION 'issue #3281 roster parity postcondition failed: % is callable by a client role',v_helper;
      END IF;
    END LOOP;
  END LOOP;
  IF strpos(v_list,'EXCEPTION WHEN serialization_failure OR SQLSTATE ''PT409'' THEN RAISE;')=0
     OR strpos(v_list,'||CASE WHEN v_tz IS NOT NULL THEN '':tz:''||v_tz ELSE '''' END')=0
     OR strpos(v_list,'#3281 roster parity')=0
     OR has_function_privilege('anon','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.biz_guest_roster_project(uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.biz_offering_guest_roster_export_rows(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.biz_offering_guest_roster_export_rows(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.issue_4830_event_guest_capacity(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.issue_4830_event_guest_capacity(uuid)','EXECUTE')
     OR strpos(pg_get_functiondef('public.issue_4830_event_guest_capacity(uuid)'::regprocedure),'guest_order.payment_status')=0
     OR has_function_privilege('authenticated','public.issue_3281_roster_export_omitted(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.issue_3281_roster_export_omitted(uuid)','EXECUTE')
     OR NOT has_function_privilege((SELECT p.proowner FROM pg_proc p WHERE p.oid='public.issue_3281_roster_export_omitted(uuid)'::regprocedure),
       'public.issue_3281_roster_export_matches(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.biz_get_brand_people_export_job(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'issue #3281 roster parity postcondition failed';
  END IF;
END;
$postcondition$;

COMMIT;
