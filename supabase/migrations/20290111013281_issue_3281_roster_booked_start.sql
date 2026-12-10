-- issue #3281 item 7 — booked starts on the server guest roster.
--
-- An open-hours experience guest picks a start (orders.booked_start_at, #3281
-- round 1b). Until now the Host roster read those starts on the phone, after
-- the server had already searched, sorted and paged the list (#4509), so a
-- host could not find "everyone booked for 7:30" or order the list by start.
-- This moves them into the roster itself:
--   * biz_guest_roster_list rows carry bookedStarts: the distinct starts of the
--     guest's PAID orders (paid / partial_refund), ascending, [] when none. A
--     refunded order's start never shows, sorts or matches.
--   * New sort 'booked_start': earliest booked start first, guests with none
--     last, then name, then rosterKey. The signed cursor keeps its keys: the
--     activityAt slot carries the earliest start ('infinity' when none), and
--     queryHash already covers the sort, so a cursor from another sort is
--     refused as stale (PT409), never misread. For a booked-time search it
--     also covers the offering's zone, so a zone edit mid-walk is stale too.
--   * Search: when the text is shaped like a time or date ("7:30 pm", "7pm",
--     "19:30", "dec 10", "10 dec", "Thu, Dec 10, 7:30 PM", "Booked for …"),
--     it also matches guests booked then, read in the offering's own time zone
--     (events.timezone; NULL, blank, unknown or a bare offset such as "UTC+3"
--     reads as UTC, as the app does). An hour without minutes ("7pm") matches
--     the whole hour; a 1-12 hour without am/pm ("7:30") matches morning and
--     evening; a year ("Dec 10, 2026") must match too. Month and weekday names
--     are matched as whole English words, so a bare word or number ("mar",
--     "sat", "30", "decimal 10") is never a time, and name and phone search
--     behave as before. The app shows the same line in the reader's locale.
--   * The guest roster export (biz_export_brand_people + its rows) accepts
--     'booked_start' for offering_guest_roster only, so exporting while that
--     sort is chosen works, and its rows match the same booked time search.
--     The export worker writes the file ordered by person for every sort, so
--     the rows' ORDER BY (kept beside the other sorts) does not reach the file.
--     The export columns do not change.
-- Bodies are re-emitted verbatim from the database the migration chain builds
-- (pg_get_functiondef), behind an md5 drift guard, with only the hunks marked
-- "#3281 item 7" added. biz_guest_roster_list is the #4134 definition; its PT409
-- re-raise is unchanged.
--
-- BEFORE MERGE: Seth applies this migration on production with the guarded
-- helper, then reads back:
--   SELECT strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),'booked_start')>0;
-- (true). The Host web build that sends sort 'booked_start' ships only after.
-- Older Host native builds keep their own booked-start read and never send the
-- new sort; the extra field and the wider search are harmless to them.
-- The postcondition refuses the whole migration unless the roster functions'
-- owner can run every helper. Rollback order: revert the Host web build first
-- (it has no fallback for the sort), then restore the previous bodies.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','e8ec840972efd28600b0a1c12e0c0a01'),
    ('public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','22e5be6eaa7487a84546fd6221951a9e'),
    ('public.biz_offering_guest_roster_export_rows(uuid)','5995a908a962e935e65df24feeb4d719')
  ) v(sig,expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #3281 roster booked start drift: % expected %, got %',r.sig,r.expected_md5,v_actual;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- 1. Helpers. Not SECURITY DEFINER: only the roster functions call them, as
--    the roster functions' owner (the postcondition checks it may). No client
--    role, service_role included, may call them directly.
-- ---------------------------------------------------------------------------

-- The search, read as a booked time or date, or NULL when it is not one.
-- Returns {dow, year, month, day, hour, minute, ampm}; absent parts are NULL.
CREATE OR REPLACE FUNCTION public.issue_3281_booked_start_query(p_search text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE s text; m text[]; v_mon text; v_day integer; v_hour integer; v_min integer; v_ampm text;
BEGIN
  IF p_search IS NULL OR length(p_search)>200 THEN RETURN NULL; END IF;
  s:=lower(p_search);
  -- The app's line uses narrow and plain no-break spaces ("7:30 PM").
  s:=regexp_replace(s,E'[\\s\\u00a0\\u202f]+',' ','g');
  s:=regexp_replace(s,'([0-9])\.([0-9][0-9])(?![0-9])','\1:\2','g');  -- 7.30 pm, 7.30pm
  s:=regexp_replace(s,'(?<![a-z])([ap])\. ?m\.?','\1m','g');         -- p.m., p. m., 7p.m.
  s:=regexp_replace(s,'[,.]',' ','g');
  s:=btrim(regexp_replace(s,' +',' ','g'));
  s:=regexp_replace(s,'^booked for ','');
  -- Whole English names only ("dec", "december"; never "decimal"), ASCII digits.
  m:=regexp_match(s,
    '^(?:(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?) )?'
    '(?:(?:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) ([0-9]{1,2})'
    '|([0-9]{1,2}) (jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?))'
    '(?: ([0-9]{4}))?(?: |$))?'
    '(?:([0-9]{1,2})(?::([0-9]{2}))? ?(am|pm)?)?$');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_mon:=left(COALESCE(m[2],m[5]),3);
  v_day:=COALESCE(m[3],m[4])::integer;
  v_hour:=m[7]::integer; v_min:=m[8]::integer; v_ampm:=m[9];
  IF v_mon IS NULL AND v_hour IS NULL THEN RETURN NULL; END IF;       -- a weekday alone is a name
  IF v_day IS NOT NULL AND v_day NOT BETWEEN 1 AND 31 THEN RETURN NULL; END IF;
  IF v_hour IS NOT NULL AND (
       (v_min IS NULL AND v_ampm IS NULL)                              -- a bare number is not a time
    OR v_min>59 OR v_hour>23
    OR (v_ampm IS NOT NULL AND v_hour NOT BETWEEN 1 AND 12)) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('dow',left(m[1],3),'year',m[6]::integer,
    'month',array_position(ARRAY['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'],v_mon),
    'day',v_day,'hour',v_hour,'minute',v_min,'ampm',v_ampm);
END;
$function$;

-- Does a booked start, read in p_tz, match the parsed query?
CREATE OR REPLACE FUNCTION public.issue_3281_booked_start_matches(p_start timestamp with time zone, p_tz text, p_query jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE((
    SELECT (q.dow IS NULL OR to_char(t.l,'dy')=q.dow)
       AND (q.year IS NULL OR extract(year FROM t.l)=q.year)
       AND (q.month IS NULL OR extract(month FROM t.l)=q.month)
       AND (q.day IS NULL OR extract(day FROM t.l)=q.day)
       AND (q.minute IS NULL OR extract(minute FROM t.l)=q.minute)
       AND (q.hour IS NULL OR CASE
             WHEN q.ampm='am' THEN extract(hour FROM t.l)=q.hour%12
             WHEN q.ampm='pm' THEN extract(hour FROM t.l)=q.hour%12+12
             WHEN q.hour BETWEEN 1 AND 12 THEN extract(hour FROM t.l)::integer%12=q.hour%12
             ELSE extract(hour FROM t.l)=q.hour END)
    FROM (SELECT p_start AT TIME ZONE COALESCE(p_tz,'UTC') AS l) t,
         jsonb_to_record(p_query) AS q(dow text,year integer,month integer,day integer,hour integer,minute integer,ampm text)
    WHERE p_start IS NOT NULL AND p_query IS NOT NULL),false)
$function$;

-- The offering's time zone, as the app reads it: NULL, blank, unknown, or not
-- shaped like a zone name ("UTC+3", "+05:30": PostgreSQL reads those POSIX
-- offsets with the opposite sign to the app) is UTC. Resolved once per call,
-- never per row.
CREATE OR REPLACE FUNCTION public.issue_3281_offering_time_zone(p_event_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v_tz text;
BEGIN
  SELECT e.timezone INTO v_tz FROM public.events e WHERE e.id=p_event_id;
  IF v_tz IS NULL OR v_tz !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' THEN RETURN 'UTC'; END IF;
  PERFORM now() AT TIME ZONE v_tz;
  RETURN v_tz;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN 'UTC';
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_booked_start_query(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_3281_booked_start_matches(timestamp with time zone,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_3281_offering_time_zone(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------
-- 2. biz_guest_roster_list (the #4134 body + bookedStarts, booked_start sort,
--    booked time search).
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
    -- #3281 item 7: a booked-time search depends on the zone, so a zone edit
    -- makes its cursor stale; every other search hashes exactly as before.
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

-- ---------------------------------------------------------------------------
-- 3. Export: accept 'booked_start' for the guest roster only, and search and
--    order its rows as the list does.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.biz_export_brand_people(p_scope text, p_event_id uuid DEFAULT NULL::uuid, p_filter text DEFAULT 'all'::text, p_search text DEFAULT NULL::text, p_sort text DEFAULT 'action_priority'::text, p_filter_snapshot jsonb DEFAULT '{}'::jsonb, p_client_request_id uuid DEFAULT gen_random_uuid(), p_brand_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_brand uuid; v_actor uuid:=auth.uid(); v_job public.brand_people_export_jobs%ROWTYPE;
  v_snapshot jsonb; v_hash text; v_search text;
BEGIN
  v_search:=lower(regexp_replace(btrim(COALESCE(p_search,'')),'[[:space:]]+',' ','g'));
  IF p_scope IS NULL OR p_filter IS NULL OR p_sort IS NULL
     OR p_scope NOT IN ('brand_book','offering_guest_roster')
     OR (p_scope='brand_book' AND (p_brand_id IS NULL OR p_event_id IS NOT NULL
       OR p_filter NOT IN ('all','reachable','suppressed')))
     OR (p_scope='offering_guest_roster' AND (p_event_id IS NULL OR p_brand_id IS NOT NULL
       OR p_filter NOT IN ('all','rsvpd','ticketed','not_yet','suppressed','needs_attention',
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
$function$
;

CREATE OR REPLACE FUNCTION public.biz_offering_guest_roster_export_rows(p_job_id uuid)
 RETURNS TABLE(row_data jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_job public.brand_people_export_jobs%ROWTYPE;
  v_booked_query jsonb; v_tz text; -- #3281 item 7
BEGIN
  SELECT * INTO v_job FROM public.brand_people_export_jobs WHERE id=p_job_id;
  IF NOT FOUND OR v_job.export_kind<>'offering_guest_roster' THEN
    RAISE EXCEPTION 'export_job_not_found' USING ERRCODE='P0002';
  END IF;
  IF NOT COALESCE((public.biz_guest_roster_rollout(v_job.brand_id)->>'exportEnabled')::boolean,false) THEN
    RAISE EXCEPTION 'guest_roster_export_disabled' USING ERRCODE='42501';
  END IF;
  -- #3281 item 7: the export searches and sorts booked starts as the list does.
  v_booked_query:=public.issue_3281_booked_start_query(v_job.filter_json->>'search');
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
  )
  SELECT jsonb_build_object(
    'personId',r.row_data->'personId','name',r.row_data->'displayName',
    'contact',r.row_data->'contactLabel','primaryStatus',r.row_data->'primaryStatus',
    'invitationStatus',r.row_data->'invitationStatus','party',r.row_data->'party',
    'checkedIn',r.row_data->'checkedIn','orderCount',jsonb_array_length(r.row_data->'orderIds'),
    'lastActivityAt',r.row_data->'latestActivityAt'
  ) FROM projected r LEFT JOIN row_starts rs ON rs.roster_key=r.row_data->>'rosterKey'
  WHERE (r.row_data->>'isExportable')::boolean
    AND (v_job.filter_json->>'search'='' OR strpos(lower(r.row_data->>'displayName'),v_job.filter_json->>'search')>0
      OR strpos(lower(COALESCE(r.row_data->>'contactLabel','')),v_job.filter_json->>'search')>0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.row_data->'orderIds') order_id
        WHERE lower(order_id)=v_job.filter_json->>'search')
      OR EXISTS (
        SELECT 1 FROM public.brand_person_contact_methods contact
        WHERE contact.brand_person_id=(r.row_data->>'personId')::uuid
          AND contact.record_state='active' AND contact.provenance_scope='brand_owned'
          AND contact.is_exportable
          AND strpos(lower(contact.normalized_value),v_job.filter_json->>'search')>0
      )
      OR (v_booked_query IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(rs.starts) s(start_at)
        WHERE public.issue_3281_booked_start_matches(s.start_at,v_tz,v_booked_query))))
    AND CASE v_job.filter_json->>'filter'
      WHEN 'all' THEN true WHEN 'no_response' THEN r.row_data->>'primaryStatus'='not_responded'
      WHEN 'confirmed' THEN r.row_data->>'primaryStatus' IN ('bought_ticket','going')
      WHEN 'needs_attention' THEN r.row_data->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')
      WHEN 'delivery_failed' THEN r.row_data->>'invitationStatus'='failed'
      WHEN 'suppressed' THEN r.row_data->>'invitationStatus'='suppressed_or_skipped'
      WHEN 'checked_in' THEN (r.row_data->>'checkedIn')::boolean
      WHEN 'not_checked_in' THEN NOT (r.row_data->>'checkedIn')::boolean
      WHEN 'not_yet' THEN r.row_data->>'primaryStatus' IN ('not_responded','not_sent','sending','invite_failed','suppressed_or_skipped')
      WHEN 'rsvpd' THEN r.row_data->>'rsvpId' IS NOT NULL
      WHEN 'ticketed' THEN (r.row_data->'party'->>'activeTickets')::integer>0
      ELSE r.row_data->>'primaryStatus'=v_job.filter_json->>'filter' END
  ORDER BY
    CASE WHEN v_job.filter_json->>'sort'='action_priority' THEN
      CASE r.row_data->>'primaryStatus'
        WHEN 'invite_failed' THEN 1 WHEN 'awaiting_approval' THEN 2 WHEN 'waitlisted' THEN 3
        WHEN 'not_responded' THEN 4 ELSE 5 END END,
    CASE WHEN v_job.filter_json->>'sort'='recent_first' THEN r.row_data->>'latestActivityAt' END DESC NULLS LAST,
    CASE WHEN v_job.filter_json->>'sort'='booked_start' THEN COALESCE(rs.starts[1],'infinity'::timestamptz) END,
    CASE WHEN v_job.filter_json->>'sort' IN ('action_priority','name_asc','booked_start') THEN lower(r.row_data->>'displayName') END,
    CASE WHEN v_job.filter_json->>'sort'='name_desc' THEN lower(r.row_data->>'displayName') END DESC,
    r.row_data->>'rosterKey';
END;
$function$
;

DO $postcondition$
DECLARE v_caller regprocedure; v_helper regprocedure;
BEGIN
  -- The roster functions run as their owner, which must be able to call every helper.
  FOREACH v_caller IN ARRAY ARRAY['public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)',
      'public.biz_offering_guest_roster_export_rows(uuid)']::regprocedure[] LOOP
    FOREACH v_helper IN ARRAY ARRAY['public.issue_3281_booked_start_query(text)',
        'public.issue_3281_booked_start_matches(timestamp with time zone,text,jsonb)',
        'public.issue_3281_offering_time_zone(uuid)']::regprocedure[] LOOP
      IF NOT has_function_privilege((SELECT p.proowner FROM pg_proc p WHERE p.oid=v_caller),v_helper,'EXECUTE') THEN
        RAISE EXCEPTION 'issue #3281 roster booked start postcondition failed: the owner of % cannot run %',v_caller,v_helper;
      END IF;
    END LOOP;
  END LOOP;
  IF strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),
       'EXCEPTION WHEN serialization_failure OR SQLSTATE ''PT409'' THEN RAISE;')=0
     OR strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),'booked_start')=0
     OR has_function_privilege('authenticated','public.issue_3281_booked_start_matches(timestamp with time zone,text,jsonb)','EXECUTE')
     OR has_function_privilege('anon','public.issue_3281_booked_start_query(text)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_3281_offering_time_zone(uuid)','EXECUTE')
     OR has_function_privilege('service_role','public.issue_3281_booked_start_query(text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'issue #3281 roster booked start postcondition failed';
  END IF;
END;
$postcondition$;

COMMIT;
