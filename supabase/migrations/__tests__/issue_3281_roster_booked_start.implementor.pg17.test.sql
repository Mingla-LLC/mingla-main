-- MINGLA-INVARIANT: I-ROSTER-BOOKED-START-SERVER | issue #3281 | biz_guest_roster_list returns each row's booked starts from paid orders only, sorts by the earliest one (none last) with an exact signed cursor, and matches a time- or date-shaped search in the offering's own zone (UTC when the zone is missing or unknown) without changing any other sort, search or page; the guest roster export accepts the sort and applies the same search, and the brand book refuses it.
-- issue #3281 item 7 — booked starts on the server guest roster
-- (20290111013281_issue_3281_roster_booked_start.sql, and the cursor zone fix
-- 20290111023281_issue_3281_roster_cursor_zone.sql).
-- Run after the full migration chain on PostgreSQL 17.
--
--   B-00  replaying the migration on a database that already has it is refused
--         by the drift guard and changes nothing, grants included (atomic);
--         the same for the cursor zone migration
--   B-01  helper grants, settings and the #4134 anchors
--   B-02  bookedStarts: paid orders only, distinct, ascending, [] when none
--   B-03  search by time and date in the offering's zone; names and bare words
--         are never read as times
--   B-04  unknown or missing zone reads as UTC; New York DST both ways
--   B-05  booked_start order: earliest first, ties by name then rosterKey,
--         microseconds kept, guests with no start last
--   B-06  paging at limits 1, 2 and 4 equals one page; the no-start boundary
--         carries 'infinity'; forged, malformed and cross-sort cursors refused;
--         a booked start or (for a booked-time search) the zone changed between
--         pages makes the cursor stale
--   B-07  the four older sorts answer exactly as the #4134 body did (old-body
--         oracle over filters, searches and every page), minus bookedStarts
--   B-08  export: roster accepts booked_start, its rows search like the list
--         and keep the list's order; brand book refuses it
--   B-09  E4: partial refunds count, pending, failed and cancelled never do;
--         midnight, morning against evening, 24-hour, a year; a start between
--         another guest's two starts; microsecond order; export with a filter
--   B-10  a read-only call as authenticated: the helpers run as the owner and
--         the zone check works without writing
\set ON_ERROR_STOP on

-------------------------------------------------------------------------------
-- B-00 (outside any transaction): the migration refuses a second run.
-------------------------------------------------------------------------------
CREATE TEMP TABLE t3281_md5 AS
SELECT s AS sig, md5(pg_get_functiondef(s::regprocedure)) AS def_md5
  FROM unnest(ARRAY[
    'public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)',
    'public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)',
    'public.biz_offering_guest_roster_export_rows(uuid)',
    'public.issue_3281_booked_start_query(text)',
    'public.issue_3281_booked_start_matches(timestamp with time zone,text,jsonb)',
    'public.issue_3281_offering_time_zone(uuid)']) s;
-- The drift guard alone (read from the migration file) names the moved body.
\set t3281_drift `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290111013281_issue_3281_roster_booked_start.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3281_drift
\set ON_ERROR_STOP on
SELECT set_config('t3281.last_error', :'LAST_ERROR_MESSAGE', false);
-- The whole file: refused (its first error aborts its own transaction) and nothing changes.
-- A grant the file would revoke proves the refusal is atomic, not just idempotent.
GRANT EXECUTE ON FUNCTION public.issue_3281_booked_start_query(text) TO authenticated;
\set ON_ERROR_STOP off
\ir ../20290111013281_issue_3281_roster_booked_start.sql
\set ON_ERROR_STOP on
DO $b00$
BEGIN
  IF current_setting('t3281.last_error') NOT LIKE 'issue #3281 roster booked start drift: public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer) expected e8ec840972efd28600b0a1c12e0c0a01, got %' THEN
    RAISE EXCEPTION 'B-00 FAIL: second run was not refused by the drift guard: %', current_setting('t3281.last_error');
  END IF;
  IF EXISTS (SELECT 1 FROM t3281_md5 t WHERE md5(pg_get_functiondef(t.sig::regprocedure)) IS DISTINCT FROM t.def_md5) THEN
    RAISE EXCEPTION 'B-00 FAIL: a refused second run changed a definition';
  END IF;
  IF NOT has_function_privilege('authenticated','public.issue_3281_booked_start_query(text)','EXECUTE') THEN
    RAISE EXCEPTION 'B-00 FAIL: a refused second run still revoked a grant (not atomic)';
  END IF;
  RAISE NOTICE 'B-00 PASS: a second run is refused whole';
END;
$b00$;
REVOKE EXECUTE ON FUNCTION public.issue_3281_booked_start_query(text) FROM authenticated;
DROP TABLE t3281_md5;

-- B-00b the cursor zone migration refuses a second run the same way.
CREATE TEMP TABLE t3281_md5 AS
SELECT md5(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure)) AS def_md5;
\set t3281_drift_zone `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290111023281_issue_3281_roster_cursor_zone.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3281_drift_zone
\set ON_ERROR_STOP on
SELECT set_config('t3281.last_error', :'LAST_ERROR_MESSAGE', false);
\set ON_ERROR_STOP off
\ir ../20290111023281_issue_3281_roster_cursor_zone.sql
\set ON_ERROR_STOP on
DO $b00b$
BEGIN
  IF current_setting('t3281.last_error') NOT LIKE 'issue #3281 roster cursor zone drift: public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer) expected 9e6e6fd7962124105931ba48d19854ca, got %' THEN
    RAISE EXCEPTION 'B-00b FAIL: second run was not refused by the drift guard: %', current_setting('t3281.last_error');
  END IF;
  IF (SELECT def_md5 FROM t3281_md5) IS DISTINCT FROM
     md5(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure)) THEN
    RAISE EXCEPTION 'B-00b FAIL: a refused second run changed the roster list';
  END IF;
  IF strpos(pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure),
       '||CASE WHEN v_tz IS NOT NULL THEN '':tz:''||v_tz ELSE '''' END')=0 THEN
    RAISE EXCEPTION 'B-00b FAIL: the zone is not in queryHash';
  END IF;
  RAISE NOTICE 'B-00b PASS: the cursor zone migration is applied and refuses a second run';
END;
$b00b$;
DROP TABLE t3281_md5;

-- The #4134 section B body, renamed, as the oracle for B-07.
\set t3281_old `sed -n '/^CREATE OR REPLACE FUNCTION public.biz_guest_roster_list(p_event_id uuid, p_filter text DEFAULT/,/^;$/p' supabase/migrations/20271231204134_issue_4134_pt409_application_conflicts.sql | sed '1s/FUNCTION public.biz_guest_roster_list(/FUNCTION pg_temp.t3281_old_list(/'`

BEGIN;
:t3281_old

-------------------------------------------------------------------------------
-- B-01 helpers: nobody but the roster functions' owner may call them; each
-- pins its search_path; none is a definer; the #4134 anchors are still there.
-------------------------------------------------------------------------------
DO $b01$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT p.oid, p.prosecdef, p.proconfig FROM pg_proc p
            WHERE p.oid IN ('public.issue_3281_booked_start_query(text)'::regprocedure,
                            'public.issue_3281_booked_start_matches(timestamp with time zone,text,jsonb)'::regprocedure,
                            'public.issue_3281_offering_time_zone(uuid)'::regprocedure) LOOP
    IF has_function_privilege('anon', r.oid, 'EXECUTE') OR has_function_privilege('authenticated', r.oid, 'EXECUTE')
       OR has_function_privilege('public', r.oid, 'EXECUTE') OR has_function_privilege('service_role', r.oid, 'EXECUTE')
       OR NOT has_function_privilege((SELECT p.proowner FROM pg_proc p
            WHERE p.oid='public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure), r.oid, 'EXECUTE')
       OR NOT has_function_privilege((SELECT p.proowner FROM pg_proc p
            WHERE p.oid='public.biz_offering_guest_roster_export_rows(uuid)'::regprocedure), r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'B-01 FAIL: % grants drifted', r.oid::regprocedure;
    END IF;
    IF r.prosecdef OR r.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp'] THEN
      RAISE EXCEPTION 'B-01 FAIL: % definer or search_path drifted: % %', r.oid::regprocedure, r.prosecdef, r.proconfig;
    END IF;
  END LOOP;
  v_def := pg_get_functiondef('public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)'::regprocedure);
  IF strpos(v_def, 'EXCEPTION WHEN serialization_failure OR SQLSTATE ''PT409'' THEN RAISE;') = 0
     OR strpos(v_def, E'  BEGIN\n    IF p_cursor IS NOT NULL AND (\n') = 0
     OR has_function_privilege('anon','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.biz_guest_roster_list(uuid,text,text,text,jsonb,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.biz_offering_guest_roster_export_rows(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.biz_export_brand_people(text,uuid,text,text,text,jsonb,uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'B-01 FAIL: #4134 anchor or roster grant drifted';
  END IF;
  RAISE NOTICE 'B-01 PASS: helpers private, search_path pinned, #4134 anchors kept';
END;
$b01$;

-- B-01b the parser on its own: what reads as a time or date, and what never does.
DO $b01b$
DECLARE c record; v jsonb;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('7:30 pm','{"ampm":"pm","day":null,"dow":null,"hour":7,"minute":30,"month":null,"year":null}'),
    ('19:30','{"ampm":null,"day":null,"dow":null,"hour":19,"minute":30,"month":null,"year":null}'),
    ('10 dec','{"ampm":null,"day":10,"dow":null,"hour":null,"minute":null,"month":12,"year":null}'),
    ('thu dec 10 7pm','{"ampm":"pm","day":10,"dow":"thu","hour":7,"minute":null,"month":12,"year":null}'),
    ('7.30pm','{"ampm":"pm","day":null,"dow":null,"hour":7,"minute":30,"month":null,"year":null}'),
    ('7:30p.m.','{"ampm":"pm","day":null,"dow":null,"hour":7,"minute":30,"month":null,"year":null}'),
    ('7p.m.','{"ampm":"pm","day":null,"dow":null,"hour":7,"minute":null,"month":null,"year":null}'),
    ('Dec 10, 2026','{"ampm":null,"day":10,"dow":null,"hour":null,"minute":null,"month":12,"year":2026}'),
    ('wednesday september 9 2026 12am','{"ampm":"am","day":9,"dow":"wed","hour":12,"minute":null,"month":9,"year":2026}'),
    ('Tues, Sept 8','{"ampm":null,"day":8,"dow":"tue","hour":null,"minute":null,"month":9,"year":null}')
  ) t(q,expected) LOOP
    v:=public.issue_3281_booked_start_query(c.q);
    IF v IS DISTINCT FROM c.expected::jsonb THEN RAISE EXCEPTION 'B-01b FAIL: % read as %',c.q,v; END IF;
  END LOOP;
  FOR c IN SELECT * FROM unnest(ARRAY['','  ','sat','thursday','dec','mar','am','pm','30','7','7 30','dec 32','0 dec',
      '13pm','0am','24:00','7:60','ada','amara','sat 7','x7pm','decimal 10','mayor 5','wedding 7pm','marching 3',
      'dec 10 7','dec 10 20261',chr(65303)||':30 pm',chr(1639)||':30 pm',NULL]) q LOOP
    IF public.issue_3281_booked_start_query(c.q) IS NOT NULL THEN
      RAISE EXCEPTION 'B-01b FAIL: % should not read as a time or date: %',c.q,public.issue_3281_booked_start_query(c.q);
    END IF;
  END LOOP;
  RAISE NOTICE 'B-01b PASS: only time- and date-shaped text is read as a booked start';
END;
$b01b$;

-------------------------------------------------------------------------------
-- Fixture. One brand, three events:
--   E1 America/Los_Angeles — the main roster
--   E2 'Bogus/Zone' (then NULL) — the UTC fallback
--   E3 America/New_York — DST
-- Guests on E1 (times in LA):
--   Cy    17:00Z Dec 10  = Thu Dec 10 09:00
--   Dee   17:00:00.000001Z = 1 µs after Cy
--   Ada   03:30Z Dec 11  = Thu Dec 10 19:30   (order …101)
--   ada   03:30Z Dec 11  = same start, same name in another case (order …102)
--   Bea   03:30Z Dec 11
--   Eve   16:00Z Dec 10  = 08:00, but REFUNDED: no start
--   Fay, Gus  no start
--   Hal   linked person, exportable: paid 01:00Z Dec 12 (Fri Dec 11 17:00),
--         paid 20:00Z Dec 12 (Sat Dec 12 12:00), and a partial refund at the
--         same 01:00Z (one start, not two), and a refunded order at 14:00Z Dec 10
--   Ida   linked person, exportable: paid 18:00Z Dec 10 (Thu Dec 10 10:00)
-------------------------------------------------------------------------------
INSERT INTO auth.users(id) VALUES ('32810000-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES ('32810000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
VALUES ('32810000-0000-4000-8000-000000000010','32810000-0000-4000-8000-000000000001',
  'Issue 3281 Roster Brand','issue-3281-roster-brand','USD',now(),now());
INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
  timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme,created_at,updated_at)
SELECT e.id,'32810000-0000-4000-8000-000000000010','32810000-0000-4000-8000-000000000001','rsvp',
  e.title,e.slug,'scheduled','public','USD',e.tz,'{}','auto',false,'{}',now(),now()
FROM (VALUES
  ('32810000-0000-4000-8000-000000000021'::uuid,'Issue 3281 LA','issue-3281-roster-la','America/Los_Angeles'),
  ('32810000-0000-4000-8000-000000000022'::uuid,'Issue 3281 Bogus','issue-3281-roster-bogus','Bogus/Zone'),
  ('32810000-0000-4000-8000-000000000023'::uuid,'Issue 3281 NY','issue-3281-roster-ny','America/New_York'),
  ('32810000-0000-4000-8000-000000000024'::uuid,'Issue 3281 LA two','issue-3281-roster-la-two','America/Los_Angeles')
) e(id,title,slug,tz);
UPDATE public.brand_team_members SET mingla_tos_version_accepted='1.0',mingla_tos_accepted_at=now()
WHERE brand_id='32810000-0000-4000-8000-000000000010';
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_unlimited)
SELECT ('32810000-0000-4000-8000-00000000003'||n)::uuid,e,'General',1000,'USD',true
FROM (VALUES (1,'32810000-0000-4000-8000-000000000021'::uuid),(2,'32810000-0000-4000-8000-000000000022'::uuid),
             (3,'32810000-0000-4000-8000-000000000023'::uuid),(4,'32810000-0000-4000-8000-000000000024'::uuid)) v(n,e);

CREATE FUNCTION pg_temp.t3281_order(p_id uuid,p_event uuid,p_name text,p_start timestamptz,p_status text)
RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_name,buyer_phone,buyer_phone_e164,
    total_cents,currency,payment_status,booked_start_at)
  VALUES (p_id,p_event,lower(replace(p_name,' ','.'))||'@example.test',p_name,'+14155553281','+14155553281',
    1000,'USD',p_status,p_start);
  INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,attendee_email,qr_code,status)
  VALUES (gen_random_uuid(),p_id,(SELECT t.id FROM public.ticket_types t WHERE t.event_id=p_event),p_event,
    p_name,lower(replace(p_name,' ','.'))||'@example.test','qr-3281-'||p_id::text,
    CASE WHEN p_status='refunded' THEN 'refunded' ELSE 'valid' END);
$fn$;

SELECT pg_temp.t3281_order(o.id,'32810000-0000-4000-8000-000000000021',o.name,o.start_at,o.status)
FROM (VALUES
  ('32810000-0000-4000-8000-000000000101'::uuid,'Ada Guest','2026-12-11T03:30:00Z'::timestamptz,'paid'),
  ('32810000-0000-4000-8000-000000000102'::uuid,'ada guest','2026-12-11T03:30:00Z','paid'),
  ('32810000-0000-4000-8000-000000000100'::uuid,'Bea Guest','2026-12-11T03:30:00Z','paid'),
  ('32810000-0000-4000-8000-000000000104'::uuid,'Cy Guest','2026-12-10T17:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000105'::uuid,'Dee Guest','2026-12-10T17:00:00.000001Z','paid'),
  ('32810000-0000-4000-8000-000000000106'::uuid,'Eve Guest','2026-12-10T16:00:00Z','refunded'),
  ('32810000-0000-4000-8000-000000000107'::uuid,'Fay Guest',NULL,'paid'),
  ('32810000-0000-4000-8000-000000000108'::uuid,'Gus Guest',NULL,'paid'),
  ('32810000-0000-4000-8000-000000000111'::uuid,'Hal Linked','2026-12-12T01:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000112'::uuid,'Hal Linked','2026-12-12T20:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000113'::uuid,'Hal Linked','2026-12-12T01:00:00Z','partial_refund'),
  ('32810000-0000-4000-8000-000000000114'::uuid,'Hal Linked','2026-12-10T14:00:00Z','refunded'),
  ('32810000-0000-4000-8000-000000000121'::uuid,'Ida Linked','2026-12-10T18:00:00Z','paid')
) o(id,name,start_at,status);
SELECT pg_temp.t3281_order('32810000-0000-4000-8000-000000000201','32810000-0000-4000-8000-000000000022',
  'Zed Bogus','2026-12-11T03:30:00Z','paid');
SELECT pg_temp.t3281_order(o.id,'32810000-0000-4000-8000-000000000023',o.name,o.start_at,'paid')
FROM (VALUES
  ('32810000-0000-4000-8000-000000000301'::uuid,'Nia Edt','2026-11-01T05:30:00Z'::timestamptz),  -- 01:30 EDT
  ('32810000-0000-4000-8000-000000000302'::uuid,'Ned Est','2026-11-01T06:30:00Z'),                -- 01:30 EST
  ('32810000-0000-4000-8000-000000000303'::uuid,'Sam Spring','2027-03-14T07:30:00Z'),             -- 03:30 EDT
  ('32810000-0000-4000-8000-000000000304'::uuid,'Sol Spring','2027-03-14T06:30:00Z')              -- 01:30 EST
) o(id,name,start_at);

-- E4 (LA, Dec 15 2026 local unless noted):
--   Mia 08:00Z = 00:00 (midnight)        Mo  15:30Z = 07:30        Eva 03:30Z Dec 16 = 19:30
--   Pia 19:00Z = 11:00, partial refund   Pen / Fen / Cat 19:00Z: pending / failed / cancelled
--   Cal 20:00:00Z = 12:00 noon           Ann 1 µs after Cal (sorts after Cal, before by name)
--   Lou (linked) paid 09:00Z Dec 15 and Dec 16 (01:00), plus pending 05:00Z and
--       cancelled 05:00Z Dec 14 that never count
--   Joy (linked) 21:00Z, between Lou's two starts
--   Kim, Jo (linked) both 22:00Z; Kim's key sorts first, Jo's name does
--   Gil (linked) no start
SELECT pg_temp.t3281_order(o.id,'32810000-0000-4000-8000-000000000024',o.name,o.start_at,o.status)
FROM (VALUES
  ('32810000-0000-4000-8000-000000000401'::uuid,'Mia Guest','2026-12-15T08:00:00Z'::timestamptz,'paid'),
  ('32810000-0000-4000-8000-000000000402'::uuid,'Mo Guest','2026-12-15T15:30:00Z','paid'),
  ('32810000-0000-4000-8000-000000000403'::uuid,'Pia Guest','2026-12-15T19:00:00Z','partial_refund'),
  ('32810000-0000-4000-8000-000000000404'::uuid,'Pen Guest','2026-12-15T19:00:00Z','pending'),
  ('32810000-0000-4000-8000-000000000405'::uuid,'Fen Guest','2026-12-15T19:00:00Z','failed'),
  ('32810000-0000-4000-8000-000000000409'::uuid,'Cat Guest','2026-12-15T19:00:00Z','cancelled'),
  ('32810000-0000-4000-8000-000000000406'::uuid,'Cal Guest','2026-12-15T20:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000407'::uuid,'Ann Guest','2026-12-15T20:00:00.000001Z','paid'),
  ('32810000-0000-4000-8000-000000000408'::uuid,'Eva Guest','2026-12-16T03:30:00Z','paid'),
  ('32810000-0000-4000-8000-000000000411'::uuid,'Lou Linked','2026-12-15T09:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000412'::uuid,'Lou Linked','2026-12-16T09:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000417'::uuid,'Lou Linked','2026-12-15T05:00:00Z','pending'),
  ('32810000-0000-4000-8000-000000000418'::uuid,'Lou Linked','2026-12-14T05:00:00Z','cancelled'),
  ('32810000-0000-4000-8000-000000000413'::uuid,'Joy Linked','2026-12-15T21:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000414'::uuid,'Kim Linked','2026-12-15T22:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000415'::uuid,'Jo Linked','2026-12-15T22:00:00Z','paid'),
  ('32810000-0000-4000-8000-000000000416'::uuid,'Gil Linked',NULL,'paid')
) o(id,name,start_at,status);

INSERT INTO public.brand_people(id,brand_id,display_name) VALUES
  ('32810000-0000-4000-8000-000000000601','32810000-0000-4000-8000-000000000010','Lou Linked'),
  ('32810000-0000-4000-8000-000000000602','32810000-0000-4000-8000-000000000010','Joy Linked'),
  ('32810000-0000-4000-8000-000000000603','32810000-0000-4000-8000-000000000010','Kim Linked'),
  ('32810000-0000-4000-8000-000000000604','32810000-0000-4000-8000-000000000010','Jo Linked'),
  ('32810000-0000-4000-8000-000000000605','32810000-0000-4000-8000-000000000010','Gil Linked'),
  ('32810000-0000-4000-8000-000000000501','32810000-0000-4000-8000-000000000010','Hal Linked'),
  ('32810000-0000-4000-8000-000000000502','32810000-0000-4000-8000-000000000010','Ida Linked');
INSERT INTO public.brand_person_contact_methods(id,brand_id,brand_person_id,channel,normalized_value,
  provenance_scope,is_exportable,suppression_eligible,is_primary) VALUES
  ('32810000-0000-4000-8000-000000000511','32810000-0000-4000-8000-000000000010','32810000-0000-4000-8000-000000000501',
   'email','hal.linked@example.test','brand_owned',true,true,true),
  ('32810000-0000-4000-8000-000000000512','32810000-0000-4000-8000-000000000010','32810000-0000-4000-8000-000000000502',
   'email','ida.linked@example.test','brand_owned',true,true,true);
INSERT INTO public.brand_person_contact_methods(id,brand_id,brand_person_id,channel,normalized_value,
  provenance_scope,is_exportable,suppression_eligible,is_primary)
SELECT ('32810000-0000-4000-8000-00000000061'||n)::uuid,'32810000-0000-4000-8000-000000000010',
  ('32810000-0000-4000-8000-00000000060'||n)::uuid,'email',e,'brand_owned',true,true,true
FROM (VALUES (1,'lou.linked@example.test'),(2,'joy.linked@example.test'),(3,'kim.linked@example.test'),
             (4,'jo.linked@example.test'),(5,'gil.linked@example.test')) c(n,e);
INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,source_occurred_at)
SELECT '32810000-0000-4000-8000-000000000010',l.person,'order',l.order_id,'manual_resolution',now()
FROM (VALUES
  ('32810000-0000-4000-8000-000000000501'::uuid,'32810000-0000-4000-8000-000000000111'::uuid),
  ('32810000-0000-4000-8000-000000000501','32810000-0000-4000-8000-000000000112'),
  ('32810000-0000-4000-8000-000000000501','32810000-0000-4000-8000-000000000113'),
  ('32810000-0000-4000-8000-000000000501','32810000-0000-4000-8000-000000000114'),
  ('32810000-0000-4000-8000-000000000502','32810000-0000-4000-8000-000000000121'),
  ('32810000-0000-4000-8000-000000000601','32810000-0000-4000-8000-000000000411'),
  ('32810000-0000-4000-8000-000000000601','32810000-0000-4000-8000-000000000412'),
  ('32810000-0000-4000-8000-000000000601','32810000-0000-4000-8000-000000000417'),
  ('32810000-0000-4000-8000-000000000601','32810000-0000-4000-8000-000000000418'),
  ('32810000-0000-4000-8000-000000000602','32810000-0000-4000-8000-000000000413'),
  ('32810000-0000-4000-8000-000000000603','32810000-0000-4000-8000-000000000414'),
  ('32810000-0000-4000-8000-000000000604','32810000-0000-4000-8000-000000000415'),
  ('32810000-0000-4000-8000-000000000605','32810000-0000-4000-8000-000000000416')
) l(person,order_id);

INSERT INTO public.guest_roster_brand_rollouts(brand_id,phase)
VALUES ('32810000-0000-4000-8000-000000000010','ga') ON CONFLICT (brand_id) DO UPDATE SET phase='ga';
UPDATE public.feature_flags SET is_enabled=true
WHERE flag_key IN ('guest_roster_read_enabled','guest_roster_export_enabled');
SELECT set_config('request.jwt.claim.sub','32810000-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claims','{"sub":"32810000-0000-4000-8000-000000000001","role":"authenticated"}',true);

-- Helpers over the list.
CREATE FUNCTION pg_temp.t3281_list(p_event uuid,p_search text,p_sort text,p_cursor jsonb DEFAULT NULL,
  p_limit integer DEFAULT 100,p_filter text DEFAULT 'all') RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT public.biz_guest_roster_list(p_event,p_filter,p_search,p_sort,p_cursor,p_limit)
$fn$;
CREATE FUNCTION pg_temp.t3281_names(p jsonb) RETURNS text LANGUAGE sql AS $fn$
  SELECT COALESCE(string_agg(x->>'displayName',',' ORDER BY n),'') FROM jsonb_array_elements(p->'rows') WITH ORDINALITY a(x,n)
$fn$;
CREATE FUNCTION pg_temp.t3281_keys(p jsonb) RETURNS text[] LANGUAGE sql AS $fn$
  SELECT COALESCE(array_agg(x->>'rosterKey' ORDER BY n),'{}') FROM jsonb_array_elements(p->'rows') WITH ORDINALITY a(x,n)
$fn$;
-- Every page at p_limit, concatenated.
CREATE FUNCTION pg_temp.t3281_walk(p_event uuid,p_search text,p_sort text,p_limit integer,p_filter text DEFAULT 'all')
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE v jsonb; v_cursor jsonb; v_keys text[]:='{}'; v_guard integer:=0;
BEGIN
  LOOP
    v:=pg_temp.t3281_list(p_event,p_search,p_sort,v_cursor,p_limit,p_filter);
    v_keys:=v_keys||pg_temp.t3281_keys(v);
    v_cursor:=v->'nextCursor';
    EXIT WHEN v_cursor IS NULL OR v_cursor='null'::jsonb;
    v_guard:=v_guard+1;
    IF v_guard>50 THEN RAISE EXCEPTION 'walk did not end'; END IF;
  END LOOP;
  RETURN v_keys;
END;
$fn$;
-- Expect one error by SQLSTATE and message.
CREATE FUNCTION pg_temp.t3281_refused(p_label text,p_sql text,p_state text,p_message text) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE v_state text; v_message text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state=RETURNED_SQLSTATE, v_message=MESSAGE_TEXT;
  END;
  IF v_state IS DISTINCT FROM p_state OR v_message IS DISTINCT FROM p_message THEN
    RAISE EXCEPTION '% FAIL: expected % %, got % %',p_label,p_state,p_message,v_state,v_message;
  END IF;
END;
$fn$;

-------------------------------------------------------------------------------
-- B-02 bookedStarts.
-------------------------------------------------------------------------------
DO $b02$
DECLARE v jsonb; r jsonb;
BEGIN
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','name_asc');
  IF jsonb_array_length(v->'rows')<>10 THEN
    RAISE EXCEPTION 'B-02 FAIL: expected 10 rows, got %: %',jsonb_array_length(v->'rows'),pg_temp.t3281_names(v);
  END IF;
  FOR r IN SELECT x FROM jsonb_array_elements(v->'rows') x LOOP
    IF jsonb_typeof(r->'bookedStarts')<>'array' THEN
      RAISE EXCEPTION 'B-02 FAIL: % bookedStarts is not an array: %',r->>'displayName',r->'bookedStarts';
    END IF;
  END LOOP;
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Hal Linked';
  IF (SELECT array_agg(s::timestamptz ORDER BY n) FROM jsonb_array_elements_text(r->'bookedStarts') WITH ORDINALITY a(s,n))
     IS DISTINCT FROM ARRAY['2026-12-12T01:00:00Z','2026-12-12T20:00:00Z']::timestamptz[] THEN
    RAISE EXCEPTION 'B-02 FAIL: Hal should hold two distinct paid starts, ascending, no refunded one: %',r->'bookedStarts';
  END IF;
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Eve Guest';
  IF r->'bookedStarts'<>'[]'::jsonb THEN
    RAISE EXCEPTION 'B-02 FAIL: a refunded order''s start showed: %',r->'bookedStarts';
  END IF;
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Fay Guest';
  IF r->'bookedStarts'<>'[]'::jsonb THEN RAISE EXCEPTION 'B-02 FAIL: no start should be []: %',r->'bookedStarts'; END IF;
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Dee Guest';
  IF (r->'bookedStarts'->>0)::timestamptz<>'2026-12-10T17:00:00.000001Z'::timestamptz THEN
    RAISE EXCEPTION 'B-02 FAIL: microseconds lost: %',r->'bookedStarts';
  END IF;
  RAISE NOTICE 'B-02 PASS: bookedStarts are the paid starts, distinct and ascending';
END;
$b02$;

-------------------------------------------------------------------------------
-- B-03 search by booked time and date (LA).
-------------------------------------------------------------------------------
DO $b03$
DECLARE c record; v jsonb;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('7:30 pm','Ada Guest,ada guest,Bea Guest'),
    ('7:30pm','Ada Guest,ada guest,Bea Guest'),
    ('7:30 P.M.','Ada Guest,ada guest,Bea Guest'),
    ('7.30 pm','Ada Guest,ada guest,Bea Guest'),
    ('19:30','Ada Guest,ada guest,Bea Guest'),
    ('7:30','Ada Guest,ada guest,Bea Guest'),
    ('7pm','Ada Guest,ada guest,Bea Guest'),
    ('7 pm','Ada Guest,ada guest,Bea Guest'),
    ('Thu, Dec 10, 7:30 PM','Ada Guest,ada guest,Bea Guest'),
    ('Booked for Thu, Dec 10, 7:30'||chr(8239)||'PM','Ada Guest,ada guest,Bea Guest'),
    ('thursday december 10 7:30 pm','Ada Guest,ada guest,Bea Guest'),
    ('9am','Cy Guest,Dee Guest'),
    ('9:00 am','Cy Guest,Dee Guest'),
    ('dec 10','Ada Guest,ada guest,Bea Guest,Cy Guest,Dee Guest,Ida Linked'),
    ('10 dec','Ada Guest,ada guest,Bea Guest,Cy Guest,Dee Guest,Ida Linked'),
    ('10am','Ida Linked'),
    ('dec 11','Hal Linked'),
    ('12pm','Hal Linked'),
    ('sat dec 12','Hal Linked'),
    ('5pm','Hal Linked'),
    ('fri dec 10',''),
    ('dec 11 7:30 pm',''),
    ('03:30',''),
    ('8am',''),
    ('2pm',''),
    ('sat',''),
    ('thu',''),
    ('dec',''),
    ('mar',''),
    ('30',''),
    ('pm',''),
    ('ada','Ada Guest,ada guest'),
    ('hal.linked@example','Hal Linked')
  ) t(q,expected) LOOP
    v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021',c.q,'name_asc');
    IF pg_temp.t3281_names(v)<>c.expected THEN
      RAISE EXCEPTION 'B-03 FAIL: search % expected [%] got [%]',c.q,c.expected,pg_temp.t3281_names(v);
    END IF;
  END LOOP;
  -- The search may still be invalid (length, control characters) exactly as before.
  PERFORM pg_temp.t3281_refused('B-03 control',
    format('SELECT public.biz_guest_roster_list(%L,''all'',%L,''booked_start'',NULL,10)',
      '32810000-0000-4000-8000-000000000021','7pm'||chr(1)),'22023','guest_roster_search_invalid');
  RAISE NOTICE 'B-03 PASS: time and date searches find the booked guests, nothing else';
END;
$b03$;

-------------------------------------------------------------------------------
-- B-04 time zones.
-------------------------------------------------------------------------------
DO $b04$
DECLARE v jsonb; v_zone text;
BEGIN
  -- 'Bogus/Zone' reads as UTC, never an error.
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','3:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'Zed Bogus' THEN RAISE EXCEPTION 'B-04 FAIL: unknown zone not UTC: %',v; END IF;
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','7:30 pm','booked_start');
  IF pg_temp.t3281_names(v)<>'' THEN RAISE EXCEPTION 'B-04 FAIL: unknown zone read as LA'; END IF;
  UPDATE public.events SET timezone=NULL WHERE id='32810000-0000-4000-8000-000000000022';
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','dec 11 3:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'Zed Bogus' THEN RAISE EXCEPTION 'B-04 FAIL: NULL zone not UTC: %',v; END IF;
  UPDATE public.events SET timezone='  ' WHERE id='32810000-0000-4000-8000-000000000022';
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','3:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'Zed Bogus' THEN RAISE EXCEPTION 'B-04 FAIL: blank zone not UTC: %',v; END IF;
  -- Bare offsets read as UTC: PostgreSQL would flip their sign, the app shows UTC.
  FOREACH v_zone IN ARRAY ARRAY['UTC+3','GMT+5','+05:30','-03','EST5EDT,M3.2.0,M11.1.0'] LOOP
    UPDATE public.events SET timezone=v_zone WHERE id='32810000-0000-4000-8000-000000000022';
    IF public.issue_3281_offering_time_zone('32810000-0000-4000-8000-000000000022')<>'UTC' THEN
      RAISE EXCEPTION 'B-04 FAIL: % should resolve to UTC, got %',v_zone,
        public.issue_3281_offering_time_zone('32810000-0000-4000-8000-000000000022');
    END IF;
    v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','3:30 am','booked_start');
    IF pg_temp.t3281_names(v)<>'Zed Bogus' THEN RAISE EXCEPTION 'B-04 FAIL: % not read as UTC: %',v_zone,v; END IF;
  END LOOP;
  -- An IANA Etc zone keeps its (IANA, POSIX-signed) meaning: Etc/GMT+5 is UTC-5.
  UPDATE public.events SET timezone='Etc/GMT+5' WHERE id='32810000-0000-4000-8000-000000000022';
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000022','dec 10 10:30 pm','booked_start');
  IF pg_temp.t3281_names(v)<>'Zed Bogus' THEN RAISE EXCEPTION 'B-04 FAIL: Etc/GMT+5 not UTC-5: %',v; END IF;
  UPDATE public.events SET timezone='Bogus/Zone' WHERE id='32810000-0000-4000-8000-000000000022';
  -- New York, fall back: 01:30 happens twice; both match, sorted by instant.
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000023','1:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'Nia Edt,Ned Est,Sol Spring' THEN
    RAISE EXCEPTION 'B-04 FAIL: DST 1:30 am expected Nia,Ned,Sol by instant, got %',pg_temp.t3281_names(v);
  END IF;
  -- Spring forward: 02:30 never happens; 07:30Z is 03:30 EDT.
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000023','2:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'' THEN RAISE EXCEPTION 'B-04 FAIL: a skipped local time matched: %',v; END IF;
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000023','mar 14 3:30 am','booked_start');
  IF pg_temp.t3281_names(v)<>'Sam Spring' THEN RAISE EXCEPTION 'B-04 FAIL: 03:30 EDT not found: %',v; END IF;
  -- The resolver itself.
  IF public.issue_3281_offering_time_zone('32810000-0000-4000-8000-000000000021')<>'America/Los_Angeles'
     OR public.issue_3281_offering_time_zone('32810000-0000-4000-8000-000000000022')<>'UTC'
     OR public.issue_3281_offering_time_zone('00000000-0000-4000-8000-000000000000')<>'UTC' THEN
    RAISE EXCEPTION 'B-04 FAIL: time zone resolver';
  END IF;
  RAISE NOTICE 'B-04 PASS: offering zone, UTC fallback, DST both ways';
END;
$b04$;

-------------------------------------------------------------------------------
-- B-05 booked_start order.
-------------------------------------------------------------------------------
DO $b05$
DECLARE v jsonb;
BEGIN
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start');
  IF pg_temp.t3281_names(v)<>'Cy Guest,Dee Guest,Ida Linked,Ada Guest,ada guest,Bea Guest,Hal Linked,Eve Guest,Fay Guest,Gus Guest' THEN
    RAISE EXCEPTION 'B-05 FAIL: booked_start order: %',pg_temp.t3281_names(v);
  END IF;
  IF (v->'rows'->3->>'rosterKey')<>'order:32810000-0000-4000-8000-000000000101'
     OR (v->'rows'->4->>'rosterKey')<>'order:32810000-0000-4000-8000-000000000102' THEN
    RAISE EXCEPTION 'B-05 FAIL: same start and name not broken by rosterKey';
  END IF;
  -- Filters and summary are untouched by the sort.
  IF (v->'summary'->>'all')::integer<>10 THEN RAISE EXCEPTION 'B-05 FAIL: summary changed: %',v->'summary'; END IF;
  RAISE NOTICE 'B-05 PASS: earliest start first, ties by name then key, none last';
END;
$b05$;

-------------------------------------------------------------------------------
-- B-06 paging and cursors.
-------------------------------------------------------------------------------
DO $b06$
DECLARE v_one text[]; v_lim integer; v jsonb; v_cursor jsonb; v_bad jsonb;
BEGIN
  v_one:=pg_temp.t3281_keys(pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start'));
  FOREACH v_lim IN ARRAY ARRAY[1,2,4] LOOP
    IF pg_temp.t3281_walk('32810000-0000-4000-8000-000000000021','','booked_start',v_lim)<>v_one THEN
      RAISE EXCEPTION 'B-06 FAIL: paging at % differs from one page',v_lim;
    END IF;
  END LOOP;
  IF pg_temp.t3281_walk('32810000-0000-4000-8000-000000000021','dec 10','booked_start',2)
     <>pg_temp.t3281_keys(pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','dec 10','booked_start')) THEN
    RAISE EXCEPTION 'B-06 FAIL: paging a booked search differs from one page';
  END IF;
  -- A page that ends inside the no-start group (eight rows end on Eve) carries 'infinity'.
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start',NULL,8);
  IF v->'nextCursor'->>'activityAt'<>'infinity' OR v->'rows'->7->>'displayName'<>'Eve Guest' THEN
    RAISE EXCEPTION 'B-06 FAIL: no-start boundary cursor: %',v->'nextCursor';
  END IF;
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start',NULL,2);
  v_cursor:=v->'nextCursor';
  IF (v_cursor->>'activityAt')::timestamptz<>'2026-12-10T17:00:00.000001Z'::timestamptz THEN
    RAISE EXCEPTION 'B-06 FAIL: cursor does not carry Dee''s exact start: %',v_cursor;
  END IF;
  -- Forged: another instant, another name, another rank.
  v_bad:=jsonb_set(v_cursor,'{activityAt}','"2026-12-10T17:00:00+00:00"');
  PERFORM pg_temp.t3281_refused('B-06 forged activityAt',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',v_bad),
    '22023','guest_roster_cursor_forged');
  v_bad:=jsonb_set(v_cursor,'{name}','"zzz"');
  PERFORM pg_temp.t3281_refused('B-06 forged name',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',v_bad),
    '22023','guest_roster_cursor_forged');
  v_bad:=jsonb_set(v_cursor,'{activityAt}','"not a time"');
  PERFORM pg_temp.t3281_refused('B-06 malformed activityAt',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',v_bad),
    '22023','guest_roster_filter_invalid');
  -- Cross-sort replays are stale, both ways.
  PERFORM pg_temp.t3281_refused('B-06 booked cursor under name_asc',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''name_asc'',%L,2)','32810000-0000-4000-8000-000000000021',v_cursor),
    'PT409','guest_roster_cursor_stale');
  PERFORM pg_temp.t3281_refused('B-06 name cursor under booked_start',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',
      pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','name_asc',NULL,2)->'nextCursor'),
    'PT409','guest_roster_cursor_stale');
  -- Unknown sorts are refused, case and spaces included.
  PERFORM pg_temp.t3281_refused('B-06 sort case',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''BOOKED_START'',NULL,2)','32810000-0000-4000-8000-000000000021'),
    '22023','guest_roster_filter_invalid');
  PERFORM pg_temp.t3281_refused('B-06 sort space',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start '',NULL,2)','32810000-0000-4000-8000-000000000021'),
    '22023','guest_roster_filter_invalid');
  -- A zone edit between pages of a booked-time search makes its cursor stale
  -- (the change triggers do not watch events); a plain search's cursor is not.
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','dec 10','booked_start',NULL,2);
  v_bad:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','guest','booked_start',NULL,2)->'nextCursor';
  UPDATE public.events SET timezone='America/New_York' WHERE id='32810000-0000-4000-8000-000000000021';
  PERFORM pg_temp.t3281_refused('B-06 zone edit',
    format('SELECT public.biz_guest_roster_list(%L,''all'',''dec 10'',''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',v->'nextCursor'),
    'PT409','guest_roster_cursor_stale');
  PERFORM public.biz_guest_roster_list('32810000-0000-4000-8000-000000000021','all','guest','booked_start',v_bad,2);
  UPDATE public.events SET timezone='America/Los_Angeles' WHERE id='32810000-0000-4000-8000-000000000021';
  -- A booked start changed between pages makes the cursor stale.
  UPDATE public.orders SET booked_start_at='2026-12-10T15:00:00Z' WHERE id='32810000-0000-4000-8000-000000000100';
  PERFORM pg_temp.t3281_refused('B-06 changed start',
    format('SELECT public.biz_guest_roster_list(%L,''all'',NULL,''booked_start'',%L,2)','32810000-0000-4000-8000-000000000021',v_cursor),
    'PT409','guest_roster_cursor_stale');
  v:=pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start');
  IF v->'rows'->0->>'displayName'<>'Bea Guest' THEN
    RAISE EXCEPTION 'B-06 FAIL: an earlier start did not move Bea first: %',pg_temp.t3281_names(v);
  END IF;
  UPDATE public.orders SET booked_start_at='2026-12-11T03:30:00Z' WHERE id='32810000-0000-4000-8000-000000000100';
  RAISE NOTICE 'B-06 PASS: pages equal one page; cursors exact; forged, malformed, cross-sort and changed refused';
END;
$b06$;

-------------------------------------------------------------------------------
-- B-07 the older sorts answer exactly as the #4134 body did.
-------------------------------------------------------------------------------
DO $b07$
DECLARE v_event uuid; v_sort text; v_filter text; v_search text; v_limit integer;
  v_new jsonb; v_old jsonb; v_cursor_new jsonb; v_cursor_old jsonb; v_pages integer; v_checked integer:=0;
BEGIN
  FOREACH v_event IN ARRAY ARRAY['32810000-0000-4000-8000-000000000021','32810000-0000-4000-8000-000000000023',
      '32810000-0000-4000-8000-000000000024']::uuid[] LOOP
  FOREACH v_sort IN ARRAY ARRAY['action_priority','name_asc','name_desc','recent_first'] LOOP
  FOREACH v_filter IN ARRAY ARRAY['all','confirmed','needs_attention','ticketed'] LOOP
  FOREACH v_search IN ARRAY ARRAY['','guest','hal.linked','32810000-0000-4000-8000-000000000101','dec','sat','thu'] LOOP
  FOREACH v_limit IN ARRAY ARRAY[1,3,100] LOOP
    v_cursor_new:=NULL; v_cursor_old:=NULL; v_pages:=0;
    LOOP
      v_new:=public.biz_guest_roster_list(v_event,v_filter,v_search,v_sort,v_cursor_new,v_limit);
      v_old:=pg_temp.t3281_old_list(v_event,v_filter,v_search,v_sort,v_cursor_old,v_limit);
      -- 20290113003281 (#3281 roster parity) adds paymentMethods and
      -- eventDateIds to each row and guests and days to the summary; nothing else moves.
      -- [TEST-MOD #4931] 20290125004931 (G5) adds checkedIn to the summary only.
      v_new:=jsonb_set(v_new,'{rows}',COALESCE((SELECT jsonb_agg(x-'bookedStarts'-'paymentMethods'-'eventDateIds' ORDER BY n)
        FROM jsonb_array_elements(v_new->'rows') WITH ORDINALITY a(x,n)),'[]'::jsonb));
      v_new:=jsonb_set(v_new,'{summary}',(v_new->'summary')-'days'-'guests'-'checkedIn');
      IF v_new IS DISTINCT FROM v_old THEN
        RAISE EXCEPTION 'B-07 FAIL: % % % % limit % page %: new % old %',v_event,v_sort,v_filter,v_search,v_limit,v_pages,v_new,v_old;
      END IF;
      v_checked:=v_checked+1;
      v_cursor_new:=v_new->'nextCursor'; v_cursor_old:=v_old->'nextCursor';
      EXIT WHEN v_cursor_new IS NULL OR v_cursor_new='null'::jsonb;
      v_pages:=v_pages+1;
      IF v_pages>20 THEN RAISE EXCEPTION 'B-07 walk did not end'; END IF;
    END LOOP;
  END LOOP; END LOOP; END LOOP; END LOOP; END LOOP;
  RAISE NOTICE 'B-07 PASS: % pages of the older sorts identical to the #4134 body',v_checked;
END;
$b07$;

-------------------------------------------------------------------------------
-- B-08 export.
-------------------------------------------------------------------------------
DO $b08$
DECLARE v_job uuid; v_export text[]; v_list text[];
BEGIN
  PERFORM pg_temp.t3281_refused('B-08 brand book booked_start',
    'SELECT public.biz_export_brand_people(''brand_book'',NULL,''all'',NULL,''booked_start'',''{}'',gen_random_uuid(),''32810000-0000-4000-8000-000000000010'')',
    '22023','export_filter_invalid');
  -- The brand book still takes its own sorts.
  PERFORM public.biz_export_brand_people('brand_book',NULL,'all',NULL,'name_asc','{}',gen_random_uuid(),
    '32810000-0000-4000-8000-000000000010');

  v_job:=(public.biz_export_brand_people('offering_guest_roster','32810000-0000-4000-8000-000000000021',
    'all',NULL,'booked_start','{}',gen_random_uuid())->>'jobId')::uuid;
  SELECT array_agg(r.row_data->>'name' ORDER BY n) INTO v_export
    FROM public.biz_offering_guest_roster_export_rows(v_job) WITH ORDINALITY r(row_data,n);
  -- 20290113003281 (#3281, Seth's decision 1a): the export carries every
  -- rostered guest, not only linked people, in the list's order.
  SELECT array_agg(x->>'displayName' ORDER BY n) INTO v_list
    FROM jsonb_array_elements(pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','booked_start')->'rows')
      WITH ORDINALITY a(x,n);
  IF v_export IS DISTINCT FROM v_list THEN
    RAISE EXCEPTION 'B-08 FAIL: export booked_start order % against list %',v_export,v_list;
  END IF;
  IF v_list IS DISTINCT FROM ARRAY['Cy Guest','Dee Guest','Ida Linked','Ada Guest','ada guest','Bea Guest','Hal Linked',
       'Eve Guest','Fay Guest','Gus Guest'] THEN
    RAISE EXCEPTION 'B-08 FAIL: list booked_start order %',v_list;
  END IF;
  -- Search: "5pm" finds Hal only, in both.
  v_job:=(public.biz_export_brand_people('offering_guest_roster','32810000-0000-4000-8000-000000000021',
    'all','5pm','booked_start','{}',gen_random_uuid())->>'jobId')::uuid;
  SELECT array_agg(r.row_data->>'name' ORDER BY n) INTO v_export
    FROM public.biz_offering_guest_roster_export_rows(v_job) WITH ORDINALITY r(row_data,n);
  IF v_export IS DISTINCT FROM ARRAY['Hal Linked'] THEN RAISE EXCEPTION 'B-08 FAIL: export 5pm search %',v_export; END IF;
  -- Columns are unchanged: no booked start column in the file.
  IF EXISTS (SELECT 1 FROM public.biz_offering_guest_roster_export_rows(v_job) r WHERE r.row_data ? 'bookedStarts') THEN
    RAISE EXCEPTION 'B-08 FAIL: export rows gained bookedStarts';
  END IF;
  -- An older sort still exports.
  v_job:=(public.biz_export_brand_people('offering_guest_roster','32810000-0000-4000-8000-000000000021',
    'all',NULL,'name_desc','{}',gen_random_uuid())->>'jobId')::uuid;
  SELECT array_agg(r.row_data->>'name' ORDER BY n) INTO v_export
    FROM public.biz_offering_guest_roster_export_rows(v_job) WITH ORDINALITY r(row_data,n);
  SELECT array_agg(x->>'displayName' ORDER BY n) INTO v_list
    FROM jsonb_array_elements(pg_temp.t3281_list('32810000-0000-4000-8000-000000000021','','name_desc')->'rows')
      WITH ORDINALITY a(x,n);
  IF v_export IS DISTINCT FROM v_list OR cardinality(v_export)<>10 THEN
    RAISE EXCEPTION 'B-08 FAIL: name_desc export % against list %',v_export,v_list;
  END IF;
  RAISE NOTICE 'B-08 PASS: export rows search like the list and keep its order; brand book refuses';
END;
$b08$;

-------------------------------------------------------------------------------
-- B-09 E4: which orders count, clock edges, order and export.
-------------------------------------------------------------------------------
DO $b09$
DECLARE v jsonb; r jsonb; c record; v_export text[]; v_list text[]; v_one text[]; v_job uuid; v_lim integer;
  e4 constant uuid:='32810000-0000-4000-8000-000000000024';
BEGIN
  v:=pg_temp.t3281_list(e4,'','name_asc');
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Pia Guest';
  IF r->'bookedStarts'<>'["2026-12-15T19:00:00+00:00"]'::jsonb THEN
    RAISE EXCEPTION 'B-09 FAIL: a partial refund''s start should show: %',r;
  END IF;
  SELECT x INTO r FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName'='Lou Linked';
  IF r->'bookedStarts'<>'["2026-12-15T09:00:00+00:00","2026-12-16T09:00:00+00:00"]'::jsonb THEN
    RAISE EXCEPTION 'B-09 FAIL: Lou should hold only the two paid starts: %',r->'bookedStarts';
  END IF;
  FOR r IN SELECT x FROM jsonb_array_elements(v->'rows') x WHERE x->>'displayName' IN ('Pen Guest','Fen Guest','Cat Guest','Gil Linked') LOOP
    IF r->'bookedStarts'<>'[]'::jsonb THEN
      RAISE EXCEPTION 'B-09 FAIL: % (pending, failed, cancelled or none) should have no start: %',r->>'displayName',r->'bookedStarts';
    END IF;
  END LOOP;

  FOR c IN SELECT * FROM (VALUES
    ('11am','Pia Guest'),
    ('12am','Mia Guest'),
    ('12:00 am','Mia Guest'),
    ('12pm','Ann Guest,Cal Guest'),
    ('1am','Lou Linked'),
    ('7:30','Eva Guest,Mo Guest'),
    ('7:30 am','Mo Guest'),
    ('7:30 pm','Eva Guest'),
    ('19:30','Eva Guest'),
    ('07:30','Eva Guest,Mo Guest'),
    ('dec 16','Lou Linked'),
    ('dec 15 2026','Ann Guest,Cal Guest,Eva Guest,Jo Linked,Joy Linked,Kim Linked,Lou Linked,Mia Guest,Mo Guest,Pia Guest'),
    ('dec 15 2027',''),
    ('Tue, Dec 15, 2026, 7:30 AM','Mo Guest'),
    ('decimal 15','')
  ) t(q,expected) LOOP
    v:=pg_temp.t3281_list(e4,c.q,'name_asc');
    IF pg_temp.t3281_names(v)<>c.expected THEN
      RAISE EXCEPTION 'B-09 FAIL: search % expected [%] got [%]',c.q,c.expected,pg_temp.t3281_names(v);
    END IF;
  END LOOP;

  -- Earliest paid start first: Joy (between Lou's two starts) comes after Lou;
  -- Cal before Ann by one microsecond; Jo before Kim by name though Kim's key
  -- sorts first; no-start guests last by name.
  v:=pg_temp.t3281_list(e4,'','booked_start');
  IF pg_temp.t3281_names(v)<>'Mia Guest,Lou Linked,Mo Guest,Pia Guest,Cal Guest,Ann Guest,Joy Linked,Jo Linked,Kim Linked,Eva Guest,Cat Guest,Fen Guest,Gil Linked,Pen Guest' THEN
    RAISE EXCEPTION 'B-09 FAIL: E4 booked_start order: %',pg_temp.t3281_names(v);
  END IF;
  v_one:=pg_temp.t3281_keys(v);
  FOREACH v_lim IN ARRAY ARRAY[1,3] LOOP
    IF pg_temp.t3281_walk(e4,'','booked_start',v_lim)<>v_one THEN
      RAISE EXCEPTION 'B-09 FAIL: E4 paging at % differs from one page',v_lim;
    END IF;
  END LOOP;

  -- Export rows keep the list's order (the worker re-sorts the file by person).
  v_job:=(public.biz_export_brand_people('offering_guest_roster',e4,'all',NULL,'booked_start','{}',gen_random_uuid())->>'jobId')::uuid;
  SELECT array_agg(x.row_data->>'name' ORDER BY n) INTO v_export
    FROM public.biz_offering_guest_roster_export_rows(v_job) WITH ORDINALITY x(row_data,n);
  IF v_export IS DISTINCT FROM ARRAY(SELECT x->>'displayName' FROM jsonb_array_elements(v->'rows') WITH ORDINALITY a(x,n) ORDER BY n) THEN
    RAISE EXCEPTION 'B-09 FAIL: E4 export order % against the list',v_export;
  END IF;
  -- A filter and a booked search together pick the same guests as the list.
  v_job:=(public.biz_export_brand_people('offering_guest_roster',e4,'confirmed','dec 15','booked_start','{}',gen_random_uuid())->>'jobId')::uuid;
  SELECT array_agg(x.row_data->>'name' ORDER BY n) INTO v_export
    FROM public.biz_offering_guest_roster_export_rows(v_job) WITH ORDINALITY x(row_data,n);
  SELECT array_agg(x->>'displayName' ORDER BY n) INTO v_list
    FROM jsonb_array_elements(pg_temp.t3281_list(e4,'dec 15','booked_start',NULL,100,'confirmed')->'rows')
      WITH ORDINALITY a(x,n);
  IF v_export IS DISTINCT FROM v_list
     OR NOT v_export @> ARRAY['Lou Linked','Joy Linked','Jo Linked','Kim Linked'] THEN
    RAISE EXCEPTION 'B-09 FAIL: export confirmed + dec 15 % against list %',v_export,v_list;
  END IF;
  RAISE NOTICE 'B-09 PASS: paid and partial refunds only; clock edges; order, paging and export on E4';
END;
$b09$;

-------------------------------------------------------------------------------
-- B-10 read-only, as authenticated (as PostgREST calls it).
-------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL transaction_read_only = on;
DO $b10$
DECLARE v jsonb; v_cursor jsonb; v_keys text[]:='{}'; v_one text[]; v_guard integer:=0;
BEGIN
  IF current_setting('transaction_read_only')<>'on' OR current_user<>'authenticated' THEN
    RAISE EXCEPTION 'B-10 FAIL: not read-only as authenticated';
  END IF;
  -- An unknown zone (the resolver's exception path) and a booked search.
  v:=public.biz_guest_roster_list('32810000-0000-4000-8000-000000000022','all','3:30 am','booked_start',NULL,10);
  IF jsonb_array_length(v->'rows')<>1 OR v->'rows'->0->>'displayName'<>'Zed Bogus' THEN
    RAISE EXCEPTION 'B-10 FAIL: read-only booked search %',v;
  END IF;
  v_one:=ARRAY(SELECT x->>'rosterKey' FROM jsonb_array_elements(
    public.biz_guest_roster_list('32810000-0000-4000-8000-000000000021','all','dec 10','booked_start',NULL,100)->'rows') x);
  LOOP
    v:=public.biz_guest_roster_list('32810000-0000-4000-8000-000000000021','all','dec 10','booked_start',v_cursor,2);
    v_keys:=v_keys||ARRAY(SELECT x->>'rosterKey' FROM jsonb_array_elements(v->'rows') x);
    v_cursor:=v->'nextCursor';
    EXIT WHEN v_cursor IS NULL OR v_cursor='null'::jsonb;
    v_guard:=v_guard+1; IF v_guard>20 THEN RAISE EXCEPTION 'B-10 walk did not end'; END IF;
  END LOOP;
  IF v_keys<>v_one OR cardinality(v_one)<>6 THEN RAISE EXCEPTION 'B-10 FAIL: read-only walk % against %',v_keys,v_one; END IF;
  -- The helpers themselves stay closed to this role.
  BEGIN
    PERFORM public.issue_3281_booked_start_query('7pm');
    RAISE EXCEPTION 'B-10 FAIL: authenticated called a helper directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'B-10 PASS: read-only as authenticated; helpers run as the owner only';
END;
$b10$;

ROLLBACK;
