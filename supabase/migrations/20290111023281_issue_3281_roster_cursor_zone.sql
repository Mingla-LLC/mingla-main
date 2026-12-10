-- issue #3281 — a time zone edit makes a booked-time roster search cursor stale.
--
-- 20290111013281 (#4840) lets a time- or date-shaped search ("7:30 pm",
-- "dec 10") on biz_guest_roster_list find the guests booked then, read in the
-- offering's own time zone (events.timezone). The roster's change triggers do
-- not watch events, and queryHash did not include the zone, so after a host
-- edited the zone a cursor minted before the edit still resumed: the walk could
-- mix two matching populations and skip guests.
--
-- Now, for a booked-time search only (v_tz is set only then), the resolved zone
-- joins queryHash, so resuming after a zone edit is refused as stale (PT409)
-- and the app reloads from the top, as for any other roster change. Every other
-- search hashes exactly as before, so open cursors for them stay valid.
--
-- The body is re-emitted verbatim from the database 20290111013281 builds
-- (pg_get_functiondef), behind an md5 drift guard, with only the queryHash
-- hunk marked "#3281 cursor zone" changed. Grants are kept by CREATE OR REPLACE.
--
-- BEFORE MERGE: Seth applies 20290111013281 and then this migration on
-- production with the guarded helper, then reads back (true):
--   SELECT strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),':tz:')>0;

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE v_actual text;
BEGIN
  SELECT md5(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure)) INTO v_actual;
  IF v_actual IS DISTINCT FROM '9e6e6fd7962124105931ba48d19854ca' THEN
    RAISE EXCEPTION 'issue #3281 roster cursor zone drift: public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer) expected 9e6e6fd7962124105931ba48d19854ca, got %',v_actual;
  END IF;
END;
$drift$;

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
  IF p_filter NOT IN ('all','rsvpd','ticketed','not_yet','suppressed','needs_attention','no_response','confirmed',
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
  filtered AS (
    SELECT r,rs.starts FROM all_rows LEFT JOIN row_starts rs ON rs.roster_key=all_rows.r->>'rosterKey' WHERE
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
      AND CASE p_filter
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
        ELSE r->>'primaryStatus'=p_filter END
  ), enriched AS (
    SELECT r,starts,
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
        THEN r||jsonb_build_object('bookedStarts',COALESCE(to_jsonb(starts),'[]'::jsonb))
        ELSE r||jsonb_build_object('bookedStarts',COALESCE(to_jsonb(starts),'[]'::jsonb))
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
$function$
;

DO $postcondition$
DECLARE v_def text:=pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure);
BEGIN
  IF strpos(v_def,'EXCEPTION WHEN serialization_failure OR SQLSTATE ''PT409'' THEN RAISE;')=0
     OR strpos(v_def,'booked_start')=0
     OR strpos(v_def,'||CASE WHEN v_tz IS NOT NULL THEN '':tz:''||v_tz ELSE '''' END')=0
     OR has_function_privilege('anon','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'issue #3281 roster cursor zone postcondition failed';
  END IF;
END;
$postcondition$;

COMMIT;
