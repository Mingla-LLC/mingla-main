-- MINGLA-INVARIANT: I-3281-ROSTER-EXPORT-NO-RECORD-ANSWERS | issue #3281 | The guest export prints form answers for a guest with no person record only when their RSVP or order never had a person link, none of its addresses is erasure-tombstoned, and the answer was given for that RSVP or order.
-- issue #3281 — guest-list export follow-ups
--   20290312003281_issue_3281_roster_export_followups.sql
-- Run after the full migration chain on PostgreSQL 17, from the repository root.
--
-- "The keyed feed" is issue_3281_roster_export_rows_keyed (rosterKey and ord);
-- "the old feed" is biz_offering_guest_roster_export_rows, which an export
-- worker from before this change still calls through biz_brand_people_export_rows.
--
--   F-00  the migration refuses a second run whole (drift guard), and the
--         refused run rewrites none of the four functions
--   F-01  grants: the matcher is callable by no client role; the keyed feed,
--         the old feed and the form answers by service_role only; the keyed
--         feed is SECURITY DEFINER with a pinned search_path; all four bodies
--         carry the "#3281 export follow-ups" marker; the index
--         brand_person_source_links_any_source_idx is on (source_kind,
--         source_id), valid, and not partial
--   F-02  the fixture is real: canRetry comes from a retryable failed invite
--         on rows that read going / bought_ticket; a real erasure detaches the
--         person's links (never deletes them) and tombstones their addresses;
--         the never-linked RSVPs and orders have no link row at all; one RSVP
--         has only a detached event_rsvp link and no tombstone; one guest has
--         two paid orders at two booked starts; the brand has a second form
--         that is not this page's
--   F-03  "Needs attention": a row whose invite can be retried is in the file
--         whatever its status; the file, the list and the summary agree, with
--         and without a day chip; nothing is omitted
--   F-04  the keyed feed keeps the list's order for all five sorts (paged list
--         against ord), ord is 1..n, two calls agree, "Recent first" compares
--         instants, not their printed text, and a guest with two booked
--         starts sorts by the first; for each sort the old feed and the
--         worker's feed return the same rows in the same order, with exactly
--         the 14 old keys (no rosterKey, no ord)
--   F-05  keyed rows: the 14 printed keys plus rosterKey and ord; rosterKey is
--         the list row's own key; the old feed and the worker's feed
--         (biz_brand_people_export_rows, as service_role) are those rows
--         without the two new keys
--   F-06  form answers, "unlinked": a never-linked order and RSVP with their
--         own verified answer, keyed order:<id> / rsvp:<id>, values keyed
--         <version>:<question id> as display text; another brand's tombstone
--         blanks nothing; an order that also answered another form of the
--         brand prints only this page's form
--   F-07  form answers, "unlinked" is exactly that set: never a live-linked
--         order, a detached link (an erased or merged-away order, a
--         merged-away RSVP), a tombstoned email or phone, a borrowed account
--         answer, an answer to another form of the brand, a Blast reply, a
--         refunded or pending order, another page's order, or an RSVP that is
--         not an approved Going / Maybe
--   F-08  form answers, "rows" (by person) is unchanged: its exact value, and
--         the two maps never share a key kind
--   F-09  a brand book job and a page with no form return empty columns, rows
--         and unlinked
--   F-10  end to end: every "unlinked" key is the rosterKey of a keyed row
--         with no person, every "rows" key the personId of one
--   F-11  the answer filters hold even for rows the table's own checks forbid
--         today: an unverified, an Unknown and a Blast-contact answer on an
--         order never print
--   F-12  no migration deletes from brand_person_source_links (the privacy
--         rule relies on links being detached, never deleted)
--   F-13  the keyed feed refuses what the old feed refuses, with the same
--         SQLSTATE: a brand book job and an unknown job (P0002), a brand with
--         export switched off (42501)
--   F-14  the never-linked probe uses brand_person_source_links_any_source_idx
--         (no sequential scan of the link table) once the table has rows
\set ON_ERROR_STOP on

-------------------------------------------------------------------------------
-- F-00 (outside any transaction): a second run is refused whole.
-------------------------------------------------------------------------------
CREATE TEMP TABLE t3285_def AS
SELECT s AS sig, md5(pg_get_functiondef(s::regprocedure)) AS def_md5,
       (SELECT p.xmin::text FROM pg_proc p WHERE p.oid=s::regprocedure) AS row_xmin
  FROM unnest(ARRAY[
    'public.issue_3281_roster_export_matches(uuid)',
    'public.issue_3281_roster_export_rows_keyed(uuid)',
    'public.biz_offering_guest_roster_export_rows(uuid)',
    'public.brand_form_roster_export_answers(uuid)']) s;
-- The drift guard alone (read from the migration file) names the moved body.
\set t3285_drift `sed -n '/^DO \$drift\$$/,/^\$drift\$;$/p' supabase/migrations/20290312003281_issue_3281_roster_export_followups.sql`
\set LAST_ERROR_MESSAGE ''
\set ON_ERROR_STOP off
:t3285_drift
\set ON_ERROR_STOP on
SELECT set_config('t3285.last_error', :'LAST_ERROR_MESSAGE', false);
-- The whole file: its first error aborts its own transaction. A function it
-- re-emitted would be a new pg_proc row version (a new xmin) even with the
-- same text, so an unchanged xmin proves nothing was replaced.
\set ON_ERROR_STOP off
\ir ../20290312003281_issue_3281_roster_export_followups.sql
\set ON_ERROR_STOP on
DO $f00$
BEGIN
  IF current_setting('t3285.last_error') NOT LIKE 'issue #3281 export follow-ups drift: public.issue_3281_roster_export_matches(uuid) expected 5cfd6a102dd1008d054ac8839c92fe01, got %' THEN
    RAISE EXCEPTION 'F-00 FAIL: a second run was not refused by the drift guard: %', current_setting('t3285.last_error');
  END IF;
  IF EXISTS (SELECT 1 FROM t3285_def t WHERE md5(pg_get_functiondef(t.sig::regprocedure)) IS DISTINCT FROM t.def_md5) THEN
    RAISE EXCEPTION 'F-00 FAIL: a refused second run changed a definition';
  END IF;
  IF EXISTS (SELECT 1 FROM t3285_def t JOIN pg_proc p ON p.oid=t.sig::regprocedure WHERE p.xmin::text IS DISTINCT FROM t.row_xmin) THEN
    RAISE EXCEPTION 'F-00 FAIL: a refused second run still re-emitted a function (not atomic)';
  END IF;
  RAISE NOTICE 'F-00 PASS: a second run is refused whole and re-emits nothing';
END;
$f00$;
DROP TABLE t3285_def;

-- F-12 reads the migration files here, outside the transaction.
\set t3285_link_deletes `grep -ilE 'delete[[:space:]]+from[[:space:]]+(only[[:space:]]+)?(public\.)?brand_person_source_links' supabase/migrations/*.sql | wc -l | tr -d '[:space:]'`
\set t3285_migrations `ls supabase/migrations/*.sql | wc -l | tr -d '[:space:]'`
SELECT set_config('t3285.link_deletes', :'t3285_link_deletes', false);
SELECT set_config('t3285.migrations', :'t3285_migrations', false);

BEGIN;
-- The session reads times in Europe/London, so "Recent first" meets two
-- instants whose text order is not their time order (the hour the clocks go
-- back, 25 Oct 2026): sorting the printed text would misplace them.
SET LOCAL TimeZone='Europe/London';

-------------------------------------------------------------------------------
-- F-01 grants and markers.
-------------------------------------------------------------------------------
DO $f01$
DECLARE v_sig text; v_role text; v_index record;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(v_role,'public.issue_3281_roster_export_matches(uuid)','EXECUTE') THEN
      RAISE EXCEPTION 'F-01 FAIL: % may call the matcher',v_role;
    END IF;
  END LOOP;
  IF has_function_privilege('public','public.issue_3281_roster_export_matches(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'F-01 FAIL: PUBLIC may call the matcher';
  END IF;
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_rows_keyed(uuid)',
      'public.biz_offering_guest_roster_export_rows(uuid)','public.brand_form_roster_export_answers(uuid)'] LOOP
    IF has_function_privilege('anon',v_sig,'EXECUTE') OR has_function_privilege('authenticated',v_sig,'EXECUTE')
       OR has_function_privilege('public',v_sig,'EXECUTE')
       OR NOT has_function_privilege('service_role',v_sig,'EXECUTE') THEN
      RAISE EXCEPTION 'F-01 FAIL: % grants drifted',v_sig;
    END IF;
  END LOOP;
  -- The keyed feed reads every guest of a page: it runs as its owner, under
  -- a search_path a caller cannot redirect, exactly as the old feed does.
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_rows_keyed(uuid)',
      'public.biz_offering_guest_roster_export_rows(uuid)'] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_sig::regprocedure) THEN
      RAISE EXCEPTION 'F-01 FAIL: % is not SECURITY DEFINER',v_sig;
    END IF;
    IF (SELECT p.proconfig FROM pg_proc p WHERE p.oid=v_sig::regprocedure)
       IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
      RAISE EXCEPTION 'F-01 FAIL: % search_path is not pinned to public, pg_temp: %',v_sig,
        (SELECT p.proconfig FROM pg_proc p WHERE p.oid=v_sig::regprocedure);
    END IF;
  END LOOP;
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_matches(uuid)','public.issue_3281_roster_export_rows_keyed(uuid)',
      'public.biz_offering_guest_roster_export_rows(uuid)','public.brand_form_roster_export_answers(uuid)'] LOOP
    IF strpos(pg_get_functiondef(v_sig::regprocedure),'#3281 export follow-ups')=0 THEN
      RAISE EXCEPTION 'F-01 FAIL: % does not carry the follow-ups marker',v_sig;
    END IF;
  END LOOP;
  -- The index rule 2 of the privacy rule reads: every link, live or detached.
  SELECT i.indisvalid,i.indisready,i.indpred IS NULL AS whole,i.indexprs IS NULL AS plain,am.amname,
         ARRAY(SELECT a.attname::text FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum,n)
                JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY k.n) AS cols
    INTO v_index
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam
   WHERE i.indrelid='public.brand_person_source_links'::regclass AND c.relname='brand_person_source_links_any_source_idx';
  IF NOT FOUND THEN RAISE EXCEPTION 'F-01 FAIL: brand_person_source_links_any_source_idx does not exist'; END IF;
  IF v_index.cols IS DISTINCT FROM ARRAY['source_kind','source_id'] OR NOT v_index.plain OR v_index.amname<>'btree' THEN
    RAISE EXCEPTION 'F-01 FAIL: the index is not a btree on (source_kind, source_id): %',to_jsonb(v_index);
  END IF;
  IF NOT v_index.whole THEN
    RAISE EXCEPTION 'F-01 FAIL: the index is partial; it must cover detached links too: %',
      pg_get_indexdef('public.brand_person_source_links_any_source_idx'::regclass);
  END IF;
  IF NOT v_index.indisvalid OR NOT v_index.indisready THEN RAISE EXCEPTION 'F-01 FAIL: the index is not valid'; END IF;
  RAISE NOTICE 'F-01 PASS: the matcher is private, the three feeds are service_role only, the keyed feed is a pinned definer, all four carry the marker, the any-source index covers every link';
END;
$f01$;

-------------------------------------------------------------------------------
-- Fixture. One brand, page 1 (two days, a two-version form), page 2 (the
-- same form), page 3 (no form); a second brand for a foreign tombstone.
--
--   people with a record                      status            canRetry
--   p1 Cara Retry    invite failed, retryable; RSVP going        true
--   p2 Dana Dayretry invite failed, retryable; paid order, day 2 true
--   p3 Finn Failed   invite failed for good   invite_failed
--   p4 Nora Noreply  invite sent              not_responded
--   p5 Wade Waitlist RSVP waitlisted          waitlisted
--   p6 Abe Awaiting  RSVP going, pending      awaiting_approval
--   p7 Lia Linked    paid order o7, answered  bought_ticket
--                    and a second paid order o31, booked an hour later
--   p8 Era Erased    paid order o8, answered; ERASED for real below
--   p9 Mer Merged    paid order o9, answered; its link detached
--
--   orders with no record (o10..o19, page 1) and o30 (page 2); RSVPs with no
--   record (r20..r27; r27's event_rsvp link was merged away). Which of them
--   print answers is F-06 / F-07. A second form of the brand (not on any of
--   these pages) holds answers from o10 and o11.
-------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.u(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$fn$ SELECT ('32850000-0000-4000-8000-'||lpad(p_n::text,12,'0'))::uuid $fn$;
-- ids: brand 10/11, pages 21..23, days 31/32, people 5xx, orders 1xx, RSVPs 2xx.
CREATE FUNCTION pg_temp.o(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT pg_temp.u(100+p_n) $fn$;
CREATE FUNCTION pg_temp.r(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT pg_temp.u(200+p_n) $fn$;
CREATE FUNCTION pg_temp.pp(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT pg_temp.u(500+p_n) $fn$;

INSERT INTO auth.users(id,email) VALUES
  (pg_temp.u(1),'i3285-owner@example.test'),(pg_temp.u(2),'i3285-support@example.test'),
  (pg_temp.u(3),'i3285-account@example.test');
INSERT INTO public.creator_accounts(id) VALUES (pg_temp.u(1)),(pg_temp.u(2));
INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at) VALUES
  (pg_temp.u(10),pg_temp.u(1),'Issue 3285 Main','issue-3285-main','GBP',now(),now()),
  (pg_temp.u(11),pg_temp.u(1),'Issue 3285 Other','issue-3285-other','GBP',now(),now());
DELETE FROM public.guest_roster_brand_rollouts WHERE brand_id IN (pg_temp.u(10),pg_temp.u(11));
UPDATE public.feature_flags SET is_enabled=true WHERE flag_key IN ('guest_roster_read_enabled',
  'guest_roster_single_actions_enabled','guest_roster_bulk_actions_enabled','guest_roster_export_enabled');
INSERT INTO public.events(id,brand_id,created_by,event_type,title,slug,status,visibility,currency,
  timezone,party_types,rsvp_approval_mode,rsvp_discoverable,theme,created_at,updated_at)
SELECT pg_temp.u(20+n),pg_temp.u(10),pg_temp.u(1),'rsvp','Issue 3285 Page '||n,'issue-3285-page-'||n,
  'scheduled','public','GBP','Europe/London','{}','auto',false,'{}',now(),now() FROM generate_series(1,3) n;
UPDATE public.brand_team_members SET mingla_tos_version_accepted='1.0',mingla_tos_accepted_at=now()
WHERE brand_id=pg_temp.u(10);
DELETE FROM public.event_dates WHERE event_id IN (pg_temp.u(21),pg_temp.u(22),pg_temp.u(23));
INSERT INTO public.event_dates(id,event_id,start_at,end_at,timezone,is_master) VALUES
  (pg_temp.u(31),pg_temp.u(21),'2027-01-09T18:00:00Z','2027-01-09T23:00:00Z','Europe/London',true),
  (pg_temp.u(32),pg_temp.u(21),'2027-01-10T18:00:00Z','2027-01-10T23:00:00Z','Europe/London',false);
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_unlimited) VALUES
  (pg_temp.u(41),pg_temp.u(21),'General',1000,'GBP',true),(pg_temp.u(42),pg_temp.u(22),'General',1000,'GBP',true);

-- An order with one ticket. p_day names the ticket's day; NULL is "any day".
CREATE FUNCTION pg_temp.f_order(p_n integer,p_name text,p_email text,p_phone text,p_status text DEFAULT 'paid',
  p_day uuid DEFAULT NULL,p_event integer DEFAULT 21)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE v_ticket uuid:=gen_random_uuid();
BEGIN
  INSERT INTO public.orders(id,event_id,buyer_email,buyer_name,buyer_phone_e164,total_cents,currency,payment_status,source)
  VALUES (pg_temp.o(p_n),pg_temp.u(p_event),p_email,p_name,p_phone,1000,'GBP',p_status,'online_checkout');
  INSERT INTO public.tickets(id,order_id,ticket_type_id,event_id,attendee_name,qr_code,status)
  VALUES (v_ticket,pg_temp.o(p_n),pg_temp.u(p_event+20),pg_temp.u(p_event),p_name,'qr-3285-'||v_ticket::text,
    CASE WHEN p_status='refunded' THEN 'refunded' ELSE 'valid' END);
  IF p_day IS NOT NULL THEN
    INSERT INTO public.ticket_event_dates(ticket_id,event_date_id) VALUES (v_ticket,p_day);
  END IF;
END;
$fn$;
CREATE FUNCTION pg_temp.f_rsvp(p_n integer,p_name text,p_email text,p_phone text,p_status text DEFAULT 'going',
  p_approval text DEFAULT 'approved')
RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO public.event_rsvps(id,event_id,guest_name,guest_email,guest_phone,rsvp_status,approval_status,waitlisted_at)
  VALUES (pg_temp.r(p_n),pg_temp.u(21),p_name,p_email,p_phone,p_status,p_approval,
    CASE WHEN p_status='waitlisted' THEN now() END);
$fn$;
-- Links a source to a person. An RSVP from an invited person's own address is
-- linked by the product as it is inserted (Cara's); that link is kept.
CREATE FUNCTION pg_temp.f_link(p_person integer,p_kind text,p_source uuid) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,source_occurred_at)
  VALUES (pg_temp.u(10),pg_temp.pp(p_person),p_kind,p_source,'manual_resolution',now())
  ON CONFLICT (source_kind,source_id) WHERE detached_at IS NULL DO NOTHING;
$fn$;

INSERT INTO public.brand_people(id,brand_id,display_name)
SELECT pg_temp.pp(n),pg_temp.u(10),name FROM (VALUES (1,'Cara Retry'),(2,'Dana Dayretry'),(3,'Finn Failed'),
  (4,'Nora Noreply'),(5,'Wade Waitlist'),(6,'Abe Awaiting'),(7,'Lia Linked'),(8,'Era Erased'),(9,'Mer Merged')) v(n,name);
-- Contacts: one email each (600+n); Era also a second email and a phone.
INSERT INTO public.brand_person_contact_methods(id,brand_id,brand_person_id,channel,normalized_value,
  provenance_scope,is_exportable,suppression_eligible,is_primary)
SELECT pg_temp.u(600+n),pg_temp.u(10),pg_temp.pp(n),'email','i3285-p'||n||'@example.test','brand_owned',true,true,true
FROM generate_series(1,9) n;
INSERT INTO public.brand_person_contact_methods(id,brand_id,brand_person_id,channel,normalized_value,
  provenance_scope,is_exportable,suppression_eligible,is_primary) VALUES
  (pg_temp.u(618),pg_temp.u(10),pg_temp.pp(8),'email','i3285-era-alt@example.test','brand_owned',true,true,false),
  (pg_temp.u(628),pg_temp.u(10),pg_temp.pp(8),'phone','+447700900285','brand_owned',true,true,true);

-- Invites and their delivery attempts (p1..p4).
INSERT INTO public.brand_offering_invites(id,brand_id,event_id,brand_person_id,origin)
SELECT pg_temp.u(700+n),pg_temp.u(10),pg_temp.u(21),pg_temp.pp(n),'wizard' FROM generate_series(1,4) n;
INSERT INTO public.marketing_audiences(id,account_id,brand_id,name,query_definition)
VALUES (pg_temp.u(50),pg_temp.u(1),pg_temp.u(10),'Issue 3285 Audience','{"kind":"offering_send_group"}');
INSERT INTO public.marketing_send_groups(id,event_id,brand_id,purpose,client_request_id,channels,
  selection_snapshot,selected_count,eligible_count,reachable_count,queued_count,eligibility_hash,
  quote_hash,quoted_at,execution_snapshot_hash,created_by)
VALUES (pg_temp.u(51),pg_temp.u(21),pg_temp.u(10),'invitation',pg_temp.u(51),ARRAY['email'],'{}',4,4,4,4,
  repeat('1',64),repeat('2',64),now(),repeat('3',64),pg_temp.u(1));
INSERT INTO public.marketing_campaigns(id,account_id,brand_id,audience_id,name,channel,channel_payload,status)
VALUES (pg_temp.u(52),pg_temp.u(1),pg_temp.u(10),pg_temp.u(50),'Issue 3285 Campaign','email',
  '{"kind":"email","subject":"Issue 3285 fixture","body_html":"Issue 3285 fixture"}','sending');
INSERT INTO public.brand_offering_invite_delivery_attempts(id,invite_id,send_group_id,campaign_id,
  contact_method_id,channel,attempt_kind,attempt_ordinal,status,is_retryable,safe_reason_code,
  provider_message_id,provider_accepted_at,sent_at,failed_at,queued_at)
SELECT pg_temp.u(800+n),pg_temp.u(700+n),pg_temp.u(51),pg_temp.u(52),pg_temp.u(600+n),'email','initial',1,
  CASE WHEN n=4 THEN 'sent' ELSE 'failed' END,n IN (1,2),CASE WHEN n<4 THEN 'provider_error' END,
  CASE WHEN n=4 THEN 'provider-3285' END,CASE WHEN n=4 THEN now() END,CASE WHEN n=4 THEN now() END,
  CASE WHEN n<4 THEN now() END,now()
FROM generate_series(1,4) n;

-- RSVPs of people with a record.
SELECT pg_temp.f_rsvp(1,'Cara Retry','i3285-p1@example.test','+447700900201');
SELECT pg_temp.f_rsvp(5,'Wade Waitlist','i3285-p5@example.test','+447700900205','waitlisted');
SELECT pg_temp.f_rsvp(6,'Abe Awaiting','i3285-p6@example.test','+447700900206','going','pending');
SELECT pg_temp.f_link(1,'event_rsvp',pg_temp.r(1));
SELECT pg_temp.f_link(5,'event_rsvp',pg_temp.r(5));
SELECT pg_temp.f_link(6,'event_rsvp',pg_temp.r(6));
-- Orders of people with a record.
SELECT pg_temp.f_order(2,'Dana Dayretry','i3285-p2@example.test','+447700900102','paid',pg_temp.u(32));
SELECT pg_temp.f_order(7,'Lia Linked','i3285-p7@example.test','+447700900107');
SELECT pg_temp.f_order(8,'Era Erased','i3285-p8@example.test','+447700900285');
SELECT pg_temp.f_order(9,'Mer Merged','i3285-p9@example.test','+447700900109');
SELECT pg_temp.f_link(2,'order',pg_temp.o(2));
SELECT pg_temp.f_link(7,'order',pg_temp.o(7));
SELECT pg_temp.f_link(8,'order',pg_temp.o(8));
SELECT pg_temp.f_link(9,'order',pg_temp.o(9));
-- Lia bought twice. Her second order is linked after her first, so the feed
-- of answers by person still reads her first order's answer.
SELECT pg_temp.f_order(31,'Lia Linked','i3285-p7@example.test','+447700900107');
SELECT pg_temp.f_link(7,'order',pg_temp.o(31));
UPDATE public.brand_person_source_links SET linked_at=linked_at+interval '1 minute'
 WHERE source_kind='order' AND source_id=pg_temp.o(31);
-- The form: two questions, two versions (v2 is live), on pages 1 and 2.
CREATE FUNCTION pg_temp.f_def() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$
  SELECT '{"schema":"mingla.brand_form.v1","title":"Guest questions","intro":"Two quick questions","questions":[
    {"id":"32850000-0000-4000-8000-0000000000a1","position":0,"type":"short_text","label":"Dietary needs","required":false},
    {"id":"32850000-0000-4000-8000-0000000000a2","position":1,"type":"single_choice","label":"Meal","required":false,
     "options":[{"id":"32850000-0000-4000-8000-0000000000b1","label":"Vegetarian"},{"id":"32850000-0000-4000-8000-0000000000b2","label":"Meat"}]}]}'::jsonb
$fn$;
INSERT INTO public.brand_forms(id,brand_id,name,status,draft,created_by,updated_by)
VALUES (pg_temp.u(60),pg_temp.u(10),'Issue 3285 questions','draft',pg_temp.f_def(),pg_temp.u(1),pg_temp.u(1));
INSERT INTO public.brand_form_versions(id,form_id,version,definition,definition_sha256,published_by) VALUES
  (pg_temp.u(61),pg_temp.u(60),1,pg_temp.f_def(),encode(extensions.digest(pg_temp.f_def()::text,'sha256'),'hex'),pg_temp.u(1)),
  (pg_temp.u(62),pg_temp.u(60),2,pg_temp.f_def(),encode(extensions.digest(pg_temp.f_def()::text,'sha256'),'hex'),pg_temp.u(1));
UPDATE public.brand_forms SET status='live',live_version_id=pg_temp.u(62) WHERE id=pg_temp.u(60);
INSERT INTO public.brand_form_attachments(form_id,brand_id,event_id,mode,created_by) VALUES
  (pg_temp.u(60),pg_temp.u(10),pg_temp.u(21),'optional_on_page',pg_temp.u(1)),
  (pg_temp.u(60),pg_temp.u(10),pg_temp.u(22),'optional_on_page',pg_temp.u(1));

-- A second live form of the same brand, on none of these pages.
CREATE FUNCTION pg_temp.f_other_def() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $fn$
  SELECT '{"schema":"mingla.brand_form.v1","title":"Other questions","intro":"Another form","questions":[
    {"id":"32850000-0000-4000-8000-0000000000c1","position":0,"type":"short_text","label":"Shirt size","required":false}]}'::jsonb
$fn$;
INSERT INTO public.brand_forms(id,brand_id,name,status,draft,created_by,updated_by)
VALUES (pg_temp.u(63),pg_temp.u(10),'Issue 3285 other questions','draft',pg_temp.f_other_def(),pg_temp.u(1),pg_temp.u(1));
INSERT INTO public.brand_form_versions(id,form_id,version,definition,definition_sha256,published_by) VALUES
  (pg_temp.u(64),pg_temp.u(63),1,pg_temp.f_other_def(),encode(extensions.digest(pg_temp.f_other_def()::text,'sha256'),'hex'),pg_temp.u(1));
UPDATE public.brand_forms SET status='live',live_version_id=pg_temp.u(64) WHERE id=pg_temp.u(63);

-- One answer row. p_meal is 'b1' (Vegetarian) or 'b2' (Meat).
CREATE FUNCTION pg_temp.f_answer(p_kind text,p_id uuid,p_version integer,p_diet text,p_meal text,
  p_source text DEFAULT 'page',p_event integer DEFAULT 21)
RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO public.brand_form_responses(form_id,version_id,brand_id,event_id,rsvp_id,order_id,user_id,answers,source)
  VALUES (pg_temp.u(60),pg_temp.u(60+p_version),pg_temp.u(10),CASE WHEN p_source<>'blast' THEN pg_temp.u(p_event) END,
    CASE WHEN p_kind='rsvp' THEN p_id END,CASE WHEN p_kind='order' THEN p_id END,CASE WHEN p_kind='user' THEN p_id END,
    jsonb_build_object('32850000-0000-4000-8000-0000000000a1',p_diet,
      '32850000-0000-4000-8000-0000000000a2','32850000-0000-4000-8000-0000000000'||p_meal),p_source);
$fn$;
-- Answers given before anyone was erased or merged.
SELECT pg_temp.f_answer('order',pg_temp.o(7),1,'Lia: halal','b2');
SELECT pg_temp.f_answer('order',pg_temp.o(8),1,'Era: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(9),1,'Mer: must never print','b1');

-- Mer's record was merged away: her order's link is detached, not deleted.
UPDATE public.brand_person_source_links SET detached_at=now()
 WHERE brand_person_id=pg_temp.pp(9) AND source_kind='order' AND source_id=pg_temp.o(9);

-- Era asks to be erased: the real support flow (#1772), which detaches her
-- links and tombstones her two emails and her phone for this brand.
INSERT INTO public.support_staff(user_id,enabled,available,display_name,role)
VALUES (pg_temp.u(2),true,true,'Issue 3285 Privacy Staff','lead');
INSERT INTO public.admin_team_members(email,role,status,accepted_at)
VALUES ('i3285-support@example.test','growth','active',now());
DO $erase$
DECLARE v jsonb;
BEGIN
  v:=public.issue_1772_create_brand_person_erasure_challenge(pg_temp.u(90),pg_temp.u(91),'CASE-3285',
    pg_temp.u(10),pg_temp.pp(8),pg_temp.u(608),repeat('a',64),pg_temp.u(2));
  v:=public.issue_1772_claim_erasure_challenge_delivery(pg_temp.u(90),pg_temp.u(2));
  PERFORM public.issue_1772_finish_erasure_challenge_delivery(pg_temp.u(90),pg_temp.u(2),'sent',NULL);
  v:=public.issue_1772_execute_brand_person_erasure(pg_temp.u(90),repeat('a',64),pg_temp.u(92),pg_temp.u(2));
  IF v->>'state'<>'db_erased' THEN RAISE EXCEPTION 'fixture: the erasure did not run: %',v; END IF;
END;
$erase$;
-- Another brand erased the address Oth uses; that is none of this brand's business.
INSERT INTO public.brand_person_erasure_keys(brand_id,key_material)
VALUES (pg_temp.u(11),decode(repeat('5a',32),'hex')) ON CONFLICT (brand_id) DO NOTHING;
INSERT INTO public.brand_person_erasure_tombstones(brand_id,channel,address_fingerprint,erasure_operation_id)
SELECT pg_temp.u(11),'email',public.issue_1772_erasure_fingerprint(pg_temp.u(11),'email','i3285-oth@example.test'),o.id
  FROM public.brand_person_erasure_operations o WHERE o.challenge_id=pg_temp.u(90);


-- Guests who come after that, with no record. o12..o14 and r21 / r22 come
-- back with Era's erased addresses; the product must not link them again.
SELECT pg_temp.f_order(10,'Sam Same','i3285-sam-a@example.test','+447700900110');
SELECT pg_temp.f_order(11,'Sam Same','i3285-sam-b@example.test','+447700900111');
SELECT pg_temp.f_order(12,'Tom Tombmail','i3285-p8@example.test','+447700900112');
SELECT pg_temp.f_order(13,'Tia Tombphone','i3285-tia@example.test','+447700900285');
SELECT pg_temp.f_order(14,'Tao Tombraw','i3285-tao@example.test','+447700900114');
UPDATE public.orders SET buyer_phone='+447700900285' WHERE id=pg_temp.o(14);
SELECT pg_temp.f_order(15,'Acc Borrow','i3285-account@example.test','+447700900115');
SELECT pg_temp.f_order(16,'Bla Blast','i3285-bla@example.test','+447700900116');
SELECT pg_temp.f_order(17,'Ref Refunded','i3285-ref@example.test','+447700900117','refunded');
SELECT pg_temp.f_order(18,'Oth Brandtomb','i3285-oth@example.test','+447700900118');
SELECT pg_temp.f_order(19,'Pat Pending','i3285-pat@example.test','+447700900119','pending');
SELECT pg_temp.f_order(30,'Eve Elsewhere','i3285-eve@example.test','+447700900130','paid',NULL,22);
-- Rae's approved Going RSVP is older than #4828, which now puts such an RSVP
-- in the brand's book as it is inserted; hers was never linked (triggers off).
SELECT set_config('session_replication_role','replica',true);
SELECT pg_temp.f_rsvp(20,'Rae Rsvp','i3285-rae@example.test','+447700900220');
SELECT pg_temp.f_rsvp(27,'Mia Mergedrsvp','i3285-mia@example.test','+447700900227');
SELECT set_config('session_replication_role','origin',true);
-- Mia's RSVP was linked to a record that was then merged away: its link is
-- detached, not deleted, and nobody erased her (no tombstone).
SELECT pg_temp.f_link(9,'event_rsvp',pg_temp.r(27));
UPDATE public.brand_person_source_links SET detached_at=now()
 WHERE brand_person_id=pg_temp.pp(9) AND source_kind='event_rsvp' AND source_id=pg_temp.r(27);
SELECT pg_temp.f_rsvp(21,'Rex Tombrsvp','i3285-era-alt@example.test','+447700900221');
SELECT pg_temp.f_rsvp(22,'Rox Tombphone','i3285-rox@example.test','+447700900285');
SELECT pg_temp.f_rsvp(23,'Ned Notgoing','i3285-ned@example.test','+447700900223','not_going');
SELECT pg_temp.f_rsvp(24,'Pen Pending','i3285-pen@example.test','+447700900224','going','pending');
SELECT pg_temp.f_rsvp(25,'May Maybe','i3285-may@example.test','+447700900225','maybe');
SELECT pg_temp.f_rsvp(26,'Wes Waitlisted','i3285-wes@example.test','+447700900226','waitlisted');

SELECT pg_temp.f_answer('order',pg_temp.o(10),1,'Sam: no nuts','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(12),2,'Tom: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(13),2,'Tia: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(14),2,'Tao: must never print','b1');
SELECT pg_temp.f_answer('user',pg_temp.u(3),2,'Account: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(16),2,'Blast: must never print','b1','blast');
SELECT pg_temp.f_answer('order',pg_temp.o(17),2,'Refunded: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(18),2,'Oth: gluten free','b2');
SELECT pg_temp.f_answer('order',pg_temp.o(19),2,'Pending: must never print','b1');
SELECT pg_temp.f_answer('order',pg_temp.o(30),2,'Elsewhere: must never print','b1','page',22);
SELECT pg_temp.f_answer('rsvp',pg_temp.r(20),2,'Rae: vegan','b2');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(21),2,'Rex: must never print','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(22),2,'Rox: must never print','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(23),2,'Ned: must never print','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(24),2,'Pen: must never print','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(25),1,'May: kosher','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(26),2,'Wes: must never print','b1');
SELECT pg_temp.f_answer('rsvp',pg_temp.r(27),2,'Mia: must never print','b1');
-- Sam A also answered the brand's other form; Sam B answered only that one.
INSERT INTO public.brand_form_responses(form_id,version_id,brand_id,event_id,order_id,answers,source) VALUES
  (pg_temp.u(63),pg_temp.u(64),pg_temp.u(10),pg_temp.u(21),pg_temp.o(10),
    '{"32850000-0000-4000-8000-0000000000c1":"Other form: must never print"}','page'),
  (pg_temp.u(63),pg_temp.u(64),pg_temp.u(10),pg_temp.u(21),pg_temp.o(11),
    '{"32850000-0000-4000-8000-0000000000c1":"Other form only: must never print"}','page');

-- Activity times and booked starts for the sorts: the two Sams share a
-- latest-activity instant and a name; Sam B is booked before Sam A. Acc's
-- order belongs to the signed-in account that has an account-level answer.
-- (Triggers off for these fixture edits only: they would restamp updated_at
-- and ask for a verified contact on the account.)
SELECT set_config('session_replication_role','replica',true);
UPDATE public.orders SET buyer_user_id=pg_temp.u(3) WHERE id=pg_temp.o(15);
UPDATE public.orders SET updated_at='2026-11-01T10:00:00Z'::timestamptz+make_interval(hours=>(right(id::text,2))::integer)
 WHERE event_id=pg_temp.u(21);
UPDATE public.orders SET updated_at='2026-11-02T09:30:00.25Z' WHERE id IN (pg_temp.o(10),pg_temp.o(11));
-- Bla acted at 01:30 summer time, Ref forty minutes later at 01:10 winter time.
UPDATE public.orders SET updated_at='2026-10-25T00:30:00Z' WHERE id=pg_temp.o(16);
UPDATE public.orders SET updated_at='2026-10-25T01:10:00Z' WHERE id=pg_temp.o(17);
UPDATE public.orders SET booked_start_at='2027-01-09T20:00:00Z' WHERE id=pg_temp.o(10);
UPDATE public.orders SET booked_start_at='2027-01-09T19:00:00Z' WHERE id=pg_temp.o(11);
UPDATE public.orders SET booked_start_at='2027-01-09T19:30:00Z' WHERE id=pg_temp.o(7);
-- Lia's second start is after Sam A's: her row sorts by her first start
-- (between the Sams), and would come after both if it sorted by her last.
UPDATE public.orders SET booked_start_at='2027-01-09T20:30:00Z' WHERE id=pg_temp.o(31);
UPDATE public.event_rsvps SET updated_at='2026-11-03T08:00:00Z'::timestamptz+make_interval(mins=>(right(id::text,2))::integer)
 WHERE id IN (pg_temp.r(20),pg_temp.r(21),pg_temp.r(22),pg_temp.r(23),pg_temp.r(24),pg_temp.r(25),pg_temp.r(26),pg_temp.r(27));
SELECT set_config('session_replication_role','origin',true);

SELECT set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.u(1),'role','authenticated')::text,true);

-- The list, walked page by page with its own cursor, as the Host reads it.
CREATE FUNCTION pg_temp.f_list(p_filter text,p_sort text,p_limit integer DEFAULT 7) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v_cursor jsonb; v_page jsonb; v_rows jsonb:='[]'::jsonb; v_pages integer:=0;
BEGIN
  LOOP
    v_page:=public.biz_guest_roster_list(pg_temp.u(21),p_filter,NULL,p_sort,v_cursor,p_limit);
    v_rows:=v_rows||(v_page->'rows');
    v_cursor:=v_page->'nextCursor'; v_pages:=v_pages+1;
    EXIT WHEN v_cursor IS NULL OR v_cursor='null'::jsonb;
    IF v_pages>60 THEN RAISE EXCEPTION 'fixture: the list never ended'; END IF;
  END LOOP;
  RETURN v_rows;
END;
$fn$;
CREATE FUNCTION pg_temp.f_keys(p_rows jsonb) RETURNS text[] LANGUAGE sql AS $fn$
  SELECT COALESCE(array_agg(x->>'rosterKey' ORDER BY n),'{}') FROM jsonb_array_elements(p_rows) WITH ORDINALITY a(x,n)
$fn$;
CREATE FUNCTION pg_temp.f_job(p_filter text,p_sort text,p_event integer DEFAULT 21) RETURNS uuid LANGUAGE sql AS $fn$
  SELECT (public.biz_export_brand_people('offering_guest_roster',pg_temp.u(p_event),p_filter,NULL,p_sort,
    '{}'::jsonb,gen_random_uuid(),NULL)->>'jobId')::uuid
$fn$;
-- The keyed feed (rosterKey and ord) as a JSON array in the order the
-- function returns its rows. This is what the export worker reads now.
CREATE FUNCTION pg_temp.f_export(p_job uuid) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT COALESCE(jsonb_agg(e.row_data ORDER BY e.n),'[]'::jsonb)
  FROM public.issue_3281_roster_export_rows_keyed(p_job) WITH ORDINALITY e(row_data,n)
$fn$;
-- The old feed, in the order it returns its rows.
CREATE FUNCTION pg_temp.f_old(p_job uuid) RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT COALESCE(jsonb_agg(e.row_data ORDER BY e.n),'[]'::jsonb)
  FROM public.biz_offering_guest_roster_export_rows(p_job) WITH ORDINALITY e(row_data,n)
$fn$;
-- The old feed as a worker from before this change reads it: through
-- biz_brand_people_export_rows, as service_role.
CREATE FUNCTION pg_temp.f_worker(p_job uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  SELECT COALESCE(jsonb_agg(e.row_data ORDER BY e.n),'[]'::jsonb) INTO v
    FROM public.biz_brand_people_export_rows(p_job) WITH ORDINALITY e(row_data,n);
  RESET ROLE;
  RETURN v;
END;
$fn$;
-- The 14 keys the old feed has always returned.
CREATE FUNCTION pg_temp.f_old_keys() RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
  SELECT ARRAY['bookedStart','checkedIn','contact','day','free','invitation','lastActivityAt','name',
    'outsideCapacity','partySize','paymentMethod','personId','status','tickets']
$fn$;
-- The form answers, read the way the worker reads them.
CREATE FUNCTION pg_temp.f_answers(p_job uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v:=public.brand_form_roster_export_answers(p_job);
  RESET ROLE;
  RETURN v;
END;
$fn$;

-------------------------------------------------------------------------------
-- F-02 the fixture is what the checks below say it is.
-------------------------------------------------------------------------------
DO $f02$
DECLARE v jsonb; v_row jsonb; v_status jsonb;
BEGIN
  SELECT jsonb_object_agg(x->>'rosterKey',x) INTO v FROM jsonb_array_elements(pg_temp.f_list('all','name_asc',100)) x;
  IF (SELECT count(*) FROM jsonb_object_keys(v))<>27 THEN
    RAISE EXCEPTION 'F-02 FAIL: the roster has % rows, expected 27: %',(SELECT count(*) FROM jsonb_object_keys(v)),
      (SELECT jsonb_agg(k) FROM jsonb_object_keys(v) k);
  END IF;
  SELECT jsonb_object_agg(x.value->>'displayName',x.value->>'primaryStatus') INTO v_status
    FROM jsonb_each(v) x WHERE x.value->>'personId' IS NOT NULL;
  IF v_status IS DISTINCT FROM '{"Cara Retry":"going","Dana Dayretry":"bought_ticket","Finn Failed":"invite_failed",
      "Nora Noreply":"not_responded","Wade Waitlist":"waitlisted","Abe Awaiting":"awaiting_approval",
      "Lia Linked":"bought_ticket"}'::jsonb THEN
    RAISE EXCEPTION 'F-02 FAIL: people with a record read %',v_status;
  END IF;
  -- canRetry is real (a retryable failed invite), on rows that are not in the
  -- four needs-attention statuses, and on no other row.
  IF (SELECT array_agg(x.value->>'displayName' ORDER BY x.value->>'displayName') FROM jsonb_each(v) x
       WHERE (x.value->>'canRetry')::boolean) IS DISTINCT FROM ARRAY['Cara Retry','Dana Dayretry'] THEN
    RAISE EXCEPTION 'F-02 FAIL: canRetry rows %',(SELECT array_agg(x.value->>'displayName') FROM jsonb_each(v) x
       WHERE (x.value->>'canRetry')::boolean);
  END IF;
  IF (SELECT bool_or((x->>'canRetry')::boolean) FROM public.biz_guest_roster_project(pg_temp.u(21)) g(x)
       WHERE x->>'primaryStatus' IN ('not_responded','invite_failed','awaiting_approval','waitlisted')) THEN
    RAISE EXCEPTION 'F-02 FAIL: the canRetry rows must not already be needs-attention by status';
  END IF;
  -- Dana is on day 2 only; her row is the one a day 1 chip leaves out.
  IF v->('person:'||pg_temp.pp(2)::text)->'eventDateIds' IS DISTINCT FROM jsonb_build_array(pg_temp.u(32)) THEN
    RAISE EXCEPTION 'F-02 FAIL: Dana''s days %',v->('person:'||pg_temp.pp(2)::text)->'eventDateIds';
  END IF;
  -- The erasure detached Era's links and deleted none; her addresses are tombstoned.
  IF (SELECT count(*) FROM public.brand_person_source_links l WHERE l.brand_person_id=pg_temp.pp(8))<>1
     OR EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.brand_person_id=pg_temp.pp(8) AND l.detached_at IS NULL)
     OR (SELECT count(*) FROM public.brand_person_source_links l WHERE l.source_id=pg_temp.o(9) AND l.detached_at IS NOT NULL)<>1 THEN
    RAISE EXCEPTION 'F-02 FAIL: an erased or merged person''s link must stay, detached';
  END IF;
  IF NOT public.issue_1772_erasure_tombstoned(pg_temp.u(10),'email','i3285-p8@example.test')
     OR NOT public.issue_1772_erasure_tombstoned(pg_temp.u(10),'email','i3285-era-alt@example.test')
     OR NOT public.issue_1772_erasure_tombstoned(pg_temp.u(10),'phone','+447700900285')
     OR public.issue_1772_erasure_tombstoned(pg_temp.u(10),'email','i3285-oth@example.test')
     OR NOT public.issue_1772_erasure_tombstoned(pg_temp.u(11),'email','i3285-oth@example.test') THEN
    RAISE EXCEPTION 'F-02 FAIL: tombstones are not as the fixture says';
  END IF;
  -- Era and Mer are roster rows with no person now.
  FOREACH v_row IN ARRAY ARRAY[v->('order:'||pg_temp.o(8)::text),v->('order:'||pg_temp.o(9)::text)] LOOP
    IF v_row IS NULL OR v_row->>'personId' IS NOT NULL THEN
      RAISE EXCEPTION 'F-02 FAIL: an erased or merged guest should be a row with no person: %',v_row;
    END IF;
  END LOOP;
  -- People with a record are linked as the fixture says, and to nobody else.
  IF (SELECT count(*) FROM public.brand_people p WHERE p.brand_id=pg_temp.u(10))<>9
     OR (SELECT jsonb_object_agg(right(l.source_id::text,3),right(l.brand_person_id::text,3))
           FROM public.brand_person_source_links l WHERE l.brand_id=pg_temp.u(10) AND l.detached_at IS NULL)
        IS DISTINCT FROM '{"201":"501","205":"505","206":"506","102":"502","107":"507","131":"507"}'::jsonb THEN
    RAISE EXCEPTION 'F-02 FAIL: live links %',(SELECT jsonb_agg(jsonb_build_array(l.source_kind,l.source_id,l.brand_person_id))
      FROM public.brand_person_source_links l WHERE l.brand_id=pg_temp.u(10) AND l.detached_at IS NULL);
  END IF;
  -- The never-linked guests never had a link of any kind.
  IF EXISTS (SELECT 1 FROM public.brand_person_source_links l
      WHERE l.source_id IN (pg_temp.o(10),pg_temp.o(11),pg_temp.o(12),pg_temp.o(13),pg_temp.o(14),pg_temp.o(15),
        pg_temp.o(16),pg_temp.o(17),pg_temp.o(18),pg_temp.o(19),pg_temp.o(30),pg_temp.r(20),pg_temp.r(21),
        pg_temp.r(22),pg_temp.r(23),pg_temp.r(24),pg_temp.r(25),pg_temp.r(26))) THEN
    RAISE EXCEPTION 'F-02 FAIL: a guest meant to have no record gained a link';
  END IF;
  -- Mia's RSVP: one link, an event_rsvp one, detached; an approved Going RSVP
  -- (so it is current for the page); none of her addresses tombstoned; a
  -- roster row with no person.
  IF (SELECT count(*) FROM public.brand_person_source_links l WHERE l.source_id=pg_temp.r(27))<>1
     OR NOT EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.source_id=pg_temp.r(27)
          AND l.source_kind='event_rsvp' AND l.detached_at IS NOT NULL)
     OR NOT public.brand_form_subject_current('rsvp',pg_temp.r(27),pg_temp.u(21))
     OR public.issue_1772_erasure_tombstoned(pg_temp.u(10),'email','i3285-mia@example.test')
     OR public.issue_1772_erasure_tombstoned(pg_temp.u(10),'phone','+447700900227')
     OR v->('rsvp:'||pg_temp.r(27)::text) IS NULL OR v->('rsvp:'||pg_temp.r(27)::text)->>'personId' IS NOT NULL THEN
    RAISE EXCEPTION 'F-02 FAIL: Mia''s RSVP must be current, never tombstoned, with one detached event_rsvp link: %',
      (SELECT jsonb_agg(to_jsonb(l)) FROM public.brand_person_source_links l WHERE l.source_id=pg_temp.r(27));
  END IF;
  -- Lia's one row holds two paid orders at two booked starts, around Sam A's.
  IF v->('person:'||pg_temp.pp(7)::text)->'orderIds' IS NULL
     OR (SELECT array_agg(lower(x) ORDER BY lower(x)) FROM jsonb_array_elements_text(v->('person:'||pg_temp.pp(7)::text)->'orderIds') x)
        IS DISTINCT FROM ARRAY[pg_temp.o(7)::text,pg_temp.o(31)::text]
     OR NOT (SELECT (SELECT o.booked_start_at FROM public.orders o WHERE o.id=pg_temp.o(7))
               <(SELECT o.booked_start_at FROM public.orders o WHERE o.id=pg_temp.o(10))
             AND (SELECT o.booked_start_at FROM public.orders o WHERE o.id=pg_temp.o(10))
               <(SELECT o.booked_start_at FROM public.orders o WHERE o.id=pg_temp.o(31))) THEN
    RAISE EXCEPTION 'F-02 FAIL: Lia must have two orders whose starts straddle Sam A''s: %',v->('person:'||pg_temp.pp(7)::text);
  END IF;
  -- The brand's other form is live, is not this page's form, and holds a
  -- verified answer from o10 (which also answered this page's) and from o11
  -- (which answered nothing else).
  IF (SELECT a.form_id FROM public.brand_form_active_for_event(pg_temp.u(21)) a) IS DISTINCT FROM pg_temp.u(60)
     OR (SELECT f.brand_id FROM public.brand_forms f WHERE f.id=pg_temp.u(63) AND f.status='live') IS DISTINCT FROM pg_temp.u(10)
     OR (SELECT count(*) FROM public.brand_form_responses r WHERE r.form_id=pg_temp.u(63) AND r.verified
           AND r.source='page' AND r.event_id=pg_temp.u(21) AND r.order_id IN (pg_temp.o(10),pg_temp.o(11)))<>2
     OR (SELECT count(*) FROM public.brand_form_responses r WHERE r.order_id=pg_temp.o(10))<>2
     OR (SELECT count(*) FROM public.brand_form_responses r WHERE r.order_id=pg_temp.o(11))<>1 THEN
    RAISE EXCEPTION 'F-02 FAIL: the other form''s answers are not as the fixture says';
  END IF;
  RAISE NOTICE 'F-02 PASS: canRetry from a real retryable failure, a real erasure that detaches and tombstones, a merged-away RSVP, two booked starts, a second form, 27 roster rows';
END;
$f02$;

-------------------------------------------------------------------------------
-- F-03 "Needs attention" in the file is the list's "Needs attention".
-------------------------------------------------------------------------------
DO $f03$
DECLARE v_job uuid; v_export jsonb; v_list jsonb; v_names text[]; v_summary integer; v_filter text;
BEGIN
  v_job:=pg_temp.f_job('needs_attention','name_asc');
  v_export:=pg_temp.f_export(v_job);
  v_list:=pg_temp.f_list('needs_attention','name_asc');
  SELECT array_agg(x->>'name' ORDER BY x->>'name') INTO v_names FROM jsonb_array_elements(v_export) x;
  IF v_names IS DISTINCT FROM ARRAY['Abe Awaiting','Cara Retry','Dana Dayretry','Finn Failed','Nora Noreply','Wade Waitlist'] THEN
    RAISE EXCEPTION 'F-03 FAIL: needs attention in the file is % (a row whose invite can be retried must be in it)',v_names;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Cara Retry' AND x->>'status'='Going')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Dana Dayretry' AND x->>'status'='Bought ticket') THEN
    RAISE EXCEPTION 'F-03 FAIL: the retryable rows are not in the file with their own status: %',v_export;
  END IF;
  v_summary:=(public.biz_guest_roster_list(pg_temp.u(21),'needs_attention',NULL,'name_asc',NULL,100)->'summary'->>'needsAttention')::integer;
  IF jsonb_array_length(v_export)<>jsonb_array_length(v_list) OR jsonb_array_length(v_export)<>v_summary OR v_summary<>6 THEN
    RAISE EXCEPTION 'F-03 FAIL: file %, list %, summary %',jsonb_array_length(v_export),jsonb_array_length(v_list),v_summary;
  END IF;
  IF pg_temp.f_keys(v_export) IS DISTINCT FROM pg_temp.f_keys(v_list) THEN
    RAISE EXCEPTION 'F-03 FAIL: file rows % against list rows %',pg_temp.f_keys(v_export),pg_temp.f_keys(v_list);
  END IF;
  IF public.issue_3281_roster_export_omitted(v_job)<>0 THEN
    RAISE EXCEPTION 'F-03 FAIL: omitted % under needs attention',public.issue_3281_roster_export_omitted(v_job);
  END IF;
  -- With a day chip. Day 1 leaves out Dana (day 2 only); day 2 keeps her.
  v_filter:='needs_attention|day='||pg_temp.u(31)::text;
  v_job:=pg_temp.f_job(v_filter,'name_asc');
  v_export:=pg_temp.f_export(v_job);
  v_list:=pg_temp.f_list(v_filter,'name_asc');
  SELECT array_agg(x->>'name' ORDER BY x->>'name') INTO v_names FROM jsonb_array_elements(v_export) x;
  IF v_names IS DISTINCT FROM ARRAY['Abe Awaiting','Cara Retry','Finn Failed','Nora Noreply','Wade Waitlist']
     OR pg_temp.f_keys(v_export) IS DISTINCT FROM pg_temp.f_keys(v_list)
     OR public.issue_3281_roster_export_omitted(v_job)<>0 THEN
    RAISE EXCEPTION 'F-03 FAIL: needs attention on day 1: file %, list %',v_names,pg_temp.f_keys(v_list);
  END IF;
  v_filter:='needs_attention|day='||pg_temp.u(32)::text;
  v_job:=pg_temp.f_job(v_filter,'name_asc');
  v_export:=pg_temp.f_export(v_job);
  v_list:=pg_temp.f_list(v_filter,'name_asc');
  IF jsonb_array_length(v_export)<>6 OR pg_temp.f_keys(v_export) IS DISTINCT FROM pg_temp.f_keys(v_list)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Dana Dayretry')
     OR public.issue_3281_roster_export_omitted(v_job)<>0 THEN
    RAISE EXCEPTION 'F-03 FAIL: needs attention on day 2: file %, list %',pg_temp.f_keys(v_export),pg_temp.f_keys(v_list);
  END IF;
  RAISE NOTICE 'F-03 PASS: needs attention in the file equals the list and the summary, retryable rows included, with and without a day';
END;
$f03$;

-------------------------------------------------------------------------------
-- F-04 the file keeps the chosen sort.
-------------------------------------------------------------------------------
DO $f04$
DECLARE v_sort text; v_job uuid; v_export jsonb; v_again jsonb; v_list text[]; v_one_page text[]; v_by_ord text[];
  v_ords integer[]; v_names text[]; v_seen text[]:='{}'; v_old jsonb; v_worker jsonb; v_bad jsonb;
BEGIN
  FOREACH v_sort IN ARRAY ARRAY['action_priority','name_asc','name_desc','recent_first','booked_start'] LOOP
    v_job:=pg_temp.f_job('all',v_sort);
    v_export:=pg_temp.f_export(v_job);
    v_again:=pg_temp.f_export(v_job);
    v_list:=pg_temp.f_keys(pg_temp.f_list('all',v_sort,7));
    v_one_page:=pg_temp.f_keys(pg_temp.f_list('all',v_sort,100));
    IF cardinality(v_list)<>27 OR v_list IS DISTINCT FROM v_one_page THEN
      RAISE EXCEPTION 'F-04 FAIL: the % list paged % against one page %',v_sort,v_list,v_one_page;
    END IF;
    SELECT array_agg(x->>'rosterKey' ORDER BY (x->>'ord')::integer),array_agg((x->>'ord')::integer ORDER BY n)
      INTO v_by_ord,v_ords FROM jsonb_array_elements(v_export) WITH ORDINALITY a(x,n);
    IF v_by_ord IS DISTINCT FROM v_list THEN
      RAISE EXCEPTION 'F-04 FAIL: % file order % against list order %',v_sort,
        (SELECT array_agg(x->>'name' ORDER BY (x->>'ord')::integer) FROM jsonb_array_elements(v_export) x),
        (SELECT array_agg(x->>'displayName' ORDER BY n) FROM jsonb_array_elements(pg_temp.f_list('all',v_sort,100)) WITH ORDINALITY a(x,n));
    END IF;
    IF v_ords IS DISTINCT FROM ARRAY(SELECT generate_series(1,27)) THEN
      RAISE EXCEPTION 'F-04 FAIL: % ord is not 1..27 in returned order: %',v_sort,v_ords;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_export) x WHERE jsonb_typeof(x->'ord')<>'number') THEN
      RAISE EXCEPTION 'F-04 FAIL: % ord is not a number',v_sort;
    END IF;
    IF v_again IS DISTINCT FROM v_export THEN RAISE EXCEPTION 'F-04 FAIL: two % calls disagree',v_sort; END IF;
    SELECT array_agg(x->>'name' ORDER BY (x->>'ord')::integer) INTO v_names FROM jsonb_array_elements(v_export) x;
    -- The fixture makes each sort a different order, so one sort cannot pass for another.
    IF array_to_string(v_names,'|')=ANY(v_seen) THEN RAISE EXCEPTION 'F-04 FAIL: % repeats another sort''s order',v_sort; END IF;
    v_seen:=v_seen||array_to_string(v_names,'|');
    IF v_sort='action_priority' AND v_names[1:6] IS DISTINCT FROM
        ARRAY['Cara Retry','Dana Dayretry','Finn Failed','Abe Awaiting','Nora Noreply','Wade Waitlist'] THEN
      RAISE EXCEPTION 'F-04 FAIL: needs attention first reads %',v_names[1:6];
    END IF;
    -- Ref acted after Bla, though Bla's printed time reads later.
    IF v_sort='recent_first' AND (array_position(v_names,'Ref Refunded')>array_position(v_names,'Bla Blast')
        OR (SELECT x->>'lastActivityAt' FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Ref Refunded')
           >=(SELECT x->>'lastActivityAt' FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Bla Blast')) THEN
      RAISE EXCEPTION 'F-04 FAIL: recent first must compare instants, not printed text: %',v_names;
    END IF;
    -- Lia's two starts (19:30 and 20:30) are both printed; her row sorts by
    -- the first, between Sam B (19:00) and Sam A (20:00), as on the list.
    IF v_sort='booked_start' AND (v_names[1:3] IS DISTINCT FROM ARRAY['Sam Same','Lia Linked','Sam Same']
        OR (SELECT x->>'bookedStart' FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Lia Linked')
           IS DISTINCT FROM '2027-01-09 19:30; 2027-01-09 20:30'
        OR (SELECT array_agg(x->>'bookedStart' ORDER BY (x->>'ord')::integer) FROM jsonb_array_elements(v_export) x
             WHERE x->>'name'='Sam Same') IS DISTINCT FROM ARRAY['2027-01-09 19:00','2027-01-09 20:00']
        OR v_list[1:3] IS DISTINCT FROM ARRAY['order:'||pg_temp.o(11)::text,'person:'||pg_temp.pp(7)::text,'order:'||pg_temp.o(10)::text]) THEN
      RAISE EXCEPTION 'F-04 FAIL: booked start reads % (list %), Lia booked %',v_names[1:3],v_list[1:3],
        (SELECT x->>'bookedStart' FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Lia Linked');
    END IF;
    -- The old feed (and the same rows through the worker's entry point): the
    -- keyed rows without rosterKey and ord, one for one, in the same order.
    -- No two rows are alike, so equal arrays mean equal order.
    v_old:=pg_temp.f_old(v_job);
    v_worker:=pg_temp.f_worker(v_job);
    IF jsonb_array_length(v_old)<>27 OR jsonb_array_length(v_old)<>jsonb_array_length(v_export)
       OR jsonb_array_length(v_worker)<>jsonb_array_length(v_export) THEN
      RAISE EXCEPTION 'F-04 FAIL: % rows: keyed %, old feed %, worker feed %',v_sort,jsonb_array_length(v_export),
        jsonb_array_length(v_old),jsonb_array_length(v_worker);
    END IF;
    SELECT x INTO v_bad FROM (SELECT x FROM jsonb_array_elements(v_old) x UNION ALL SELECT x FROM jsonb_array_elements(v_worker) x) u
     WHERE ARRAY(SELECT k FROM jsonb_object_keys(x) k ORDER BY k) IS DISTINCT FROM pg_temp.f_old_keys() LIMIT 1;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'F-04 FAIL: % the old feed must return exactly its 14 keys (a worker from before this change refuses any other): %',v_sort,v_bad;
    END IF;
    IF (SELECT count(DISTINCT x) FROM jsonb_array_elements(v_old) x)<>27 THEN
      RAISE EXCEPTION 'F-04 FAIL: % two old-feed rows are alike, so their order cannot be told',v_sort;
    END IF;
    IF v_old IS DISTINCT FROM (SELECT jsonb_agg(x-'rosterKey'-'ord' ORDER BY n) FROM jsonb_array_elements(v_export) WITH ORDINALITY a(x,n)) THEN
      RAISE EXCEPTION 'F-04 FAIL: % the old feed is not the keyed rows in the keyed order: old % against keyed %',v_sort,
        (SELECT array_agg((x->>'name')||'/'||(x->>'status')||'/'||(x->>'lastActivityAt') ORDER BY n) FROM jsonb_array_elements(v_old) WITH ORDINALITY a(x,n)),
        (SELECT array_agg((x->>'name')||'/'||(x->>'status')||'/'||(x->>'lastActivityAt') ORDER BY n) FROM jsonb_array_elements(v_export) WITH ORDINALITY a(x,n));
    END IF;
    IF v_worker IS DISTINCT FROM v_old THEN
      RAISE EXCEPTION 'F-04 FAIL: % the worker feed is not the old feed in the same order: %',v_sort,
        (SELECT array_agg(x->>'name' ORDER BY n) FROM jsonb_array_elements(v_worker) WITH ORDINALITY a(x,n));
    END IF;
  END LOOP;
  -- The fixture has what makes the order hard: a shared name and a shared instant.
  IF (SELECT count(*) FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Sam Same')<>2
     OR (SELECT count(DISTINCT x->>'lastActivityAt') FROM jsonb_array_elements(v_export) x WHERE x->>'name'='Sam Same')<>1
     OR (SELECT count(DISTINCT (x->>'lastActivityAt')::timestamptz) FROM jsonb_array_elements(v_export) x)<10 THEN
    RAISE EXCEPTION 'F-04 FAIL: the fixture lost its ties';
  END IF;
  RAISE NOTICE 'F-04 PASS: the keyed feed keeps the list''s order for all five sorts, ord is 1..n, two calls agree; the old feed and the worker feed follow it with their 14 keys';
END;
$f04$;

-------------------------------------------------------------------------------
-- F-05 keys, rosterKey, the old feed and the worker's entry point.
-------------------------------------------------------------------------------
DO $f05$
DECLARE v_job uuid; v_export jsonb; v_list jsonb; v_feed jsonb; v_old jsonb; v_bad jsonb;
BEGIN
  v_job:=pg_temp.f_job('all','recent_first');
  v_export:=pg_temp.f_export(v_job);
  SELECT jsonb_object_agg(x->>'rosterKey',x) INTO v_list FROM jsonb_array_elements(pg_temp.f_list('all','recent_first',100)) x;
  SELECT x INTO v_bad FROM jsonb_array_elements(v_export) x
   WHERE ARRAY(SELECT k FROM jsonb_object_keys(x) k ORDER BY k) IS DISTINCT FROM
     ARRAY['bookedStart','checkedIn','contact','day','free','invitation','lastActivityAt','name','ord',
       'outsideCapacity','partySize','paymentMethod','personId','rosterKey','status','tickets'] LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'F-05 FAIL: a keyed row does not have the 14 printed keys plus rosterKey and ord: %',v_bad;
  END IF;
  IF ARRAY(SELECT k FROM unnest(pg_temp.f_old_keys()||ARRAY['rosterKey','ord']) k ORDER BY k) IS DISTINCT FROM
     ARRAY(SELECT k FROM jsonb_object_keys(v_export->0) k ORDER BY k) OR cardinality(pg_temp.f_old_keys())<>14 THEN
    RAISE EXCEPTION 'F-05 FAIL: the keyed keys are not the 14 old keys plus rosterKey and ord';
  END IF;
  -- rosterKey is the list row's own key: same name, same person, same instant.
  SELECT x INTO v_bad FROM jsonb_array_elements(v_export) x
   WHERE v_list->(x->>'rosterKey') IS NULL
      OR v_list->(x->>'rosterKey')->>'displayName' IS DISTINCT FROM x->>'name'
      OR v_list->(x->>'rosterKey')->'personId' IS DISTINCT FROM x->'personId'
      OR v_list->(x->>'rosterKey')->'latestActivityAt' IS DISTINCT FROM x->'lastActivityAt' LIMIT 1;
  IF v_bad IS NOT NULL OR jsonb_array_length(v_export)<>(SELECT count(*) FROM jsonb_object_keys(v_list)) THEN
    RAISE EXCEPTION 'F-05 FAIL: an export row''s rosterKey is not its list row''s: %',v_bad;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_export) x
      WHERE x->>'rosterKey' !~ '^(person|order|rsvp):[0-9a-f-]{36}$'
        OR (x->>'personId' IS NOT NULL) IS DISTINCT FROM (x->>'rosterKey' LIKE 'person:%')
        OR (x->>'personId' IS NOT NULL AND x->>'rosterKey'<>'person:'||(x->>'personId'))) THEN
    RAISE EXCEPTION 'F-05 FAIL: rosterKey shapes %',(SELECT jsonb_agg(x->'rosterKey') FROM jsonb_array_elements(v_export) x);
  END IF;
  -- A worker from before this change calls biz_brand_people_export_rows(job)
  -- as service_role and refuses a key it does not know. It, and the old feed
  -- under it, return exactly the 14 old keys, row for row what the keyed feed
  -- returns (the worker from this change calls the keyed feed as service_role).
  IF has_function_privilege('authenticated','public.biz_brand_people_export_rows(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.biz_brand_people_export_rows(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.biz_brand_people_export_rows(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'F-05 FAIL: the worker feed''s grants drifted';
  END IF;
  v_old:=pg_temp.f_old(v_job);
  v_feed:=pg_temp.f_worker(v_job);
  SELECT x INTO v_bad FROM (SELECT x FROM jsonb_array_elements(v_old) x UNION ALL SELECT x FROM jsonb_array_elements(v_feed) x) u
   WHERE x ? 'rosterKey' OR x ? 'ord'
      OR ARRAY(SELECT k FROM jsonb_object_keys(x) k ORDER BY k) IS DISTINCT FROM pg_temp.f_old_keys() LIMIT 1;
  IF v_bad IS NOT NULL OR jsonb_array_length(v_old)<>27 OR jsonb_array_length(v_feed)<>27 THEN
    RAISE EXCEPTION 'F-05 FAIL: the old feed and the worker feed must return 27 rows of exactly the 14 old keys, no rosterKey, no ord: %',v_bad;
  END IF;
  SELECT x INTO v_bad FROM jsonb_array_elements(v_export) WITH ORDINALITY a(x,n)
   WHERE (v_old->((n-1)::integer)) IS DISTINCT FROM (x-'rosterKey'-'ord')
      OR (v_feed->((n-1)::integer)) IS DISTINCT FROM (x-'rosterKey'-'ord')
      OR (x->>'ord')::bigint<>n LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'F-05 FAIL: the old feed or the worker feed differs from the keyed feed at %',v_bad;
  END IF;
  SET LOCAL ROLE service_role;
  SELECT COALESCE(jsonb_agg(e.row_data ORDER BY e.n),'[]'::jsonb) INTO v_feed
    FROM public.issue_3281_roster_export_rows_keyed(v_job) WITH ORDINALITY e(row_data,n);
  RESET ROLE;
  IF v_feed IS DISTINCT FROM v_export THEN
    RAISE EXCEPTION 'F-05 FAIL: the keyed feed read as service_role differs: %',v_feed;
  END IF;
  RAISE NOTICE 'F-05 PASS: keyed rows are the 14 printed keys plus rosterKey and ord; rosterKey is the list''s; the old feed and the worker feed are those rows with the 14 old keys only';
END;
$f05$;

-------------------------------------------------------------------------------
-- F-06 / F-07 / F-08 form answers.
-------------------------------------------------------------------------------
DO $f06$
DECLARE v_job uuid; v jsonb; v_unlinked jsonb; v_expected text[]; v_keys text[]; v_key text; v_why text;
  q1 constant text:='32850000-0000-4000-8000-0000000000a1'; q2 constant text:='32850000-0000-4000-8000-0000000000a2';
BEGIN
  v_job:=pg_temp.f_job('all','name_asc');
  v:=pg_temp.f_answers(v_job);
  v_unlinked:=v->'unlinked';
  IF v->>'formId'<>pg_temp.u(60)::text OR v->'columns' IS DISTINCT FROM jsonb_build_array(
      jsonb_build_object('key','1:'||q1,'header','Dietary needs (v1)'),jsonb_build_object('key','1:'||q2,'header','Meal (v1)'),
      jsonb_build_object('key','2:'||q1,'header','Dietary needs (v2)'),jsonb_build_object('key','2:'||q2,'header','Meal (v2)')) THEN
    RAISE EXCEPTION 'F-06 FAIL: columns %',v->'columns';
  END IF;
  IF jsonb_typeof(v_unlinked) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'F-06 FAIL: no "unlinked" map: %',v; END IF;
  -- (a) a never-linked order, (b) a never-linked RSVP, each with its own answer.
  IF v_unlinked->('order:'||pg_temp.o(10)::text) IS DISTINCT FROM jsonb_build_object('1:'||q1,'Sam: no nuts','1:'||q2,'Vegetarian') THEN
    RAISE EXCEPTION 'F-06 FAIL: the never-linked order''s answers: %',v_unlinked->('order:'||pg_temp.o(10)::text);
  END IF;
  IF v_unlinked->('rsvp:'||pg_temp.r(20)::text) IS DISTINCT FROM jsonb_build_object('2:'||q1,'Rae: vegan','2:'||q2,'Meat') THEN
    RAISE EXCEPTION 'F-06 FAIL: the never-linked RSVP''s answers: %',v_unlinked->('rsvp:'||pg_temp.r(20)::text);
  END IF;
  IF v_unlinked->('rsvp:'||pg_temp.r(25)::text) IS DISTINCT FROM jsonb_build_object('1:'||q1,'May: kosher','1:'||q2,'Vegetarian') THEN
    RAISE EXCEPTION 'F-06 FAIL: an approved Maybe RSVP''s answers: %',v_unlinked->('rsvp:'||pg_temp.r(25)::text);
  END IF;
  -- Another brand's tombstone for the same address blanks nothing here.
  IF v_unlinked->('order:'||pg_temp.o(18)::text) IS DISTINCT FROM jsonb_build_object('2:'||q1,'Oth: gluten free','2:'||q2,'Meat') THEN
    RAISE EXCEPTION 'F-06 FAIL: another brand''s tombstone blanked this brand''s guest: %',v_unlinked->('order:'||pg_temp.o(18)::text);
  END IF;
  -- Sam A (o10) also answered the brand's other form: nothing of that form is
  -- in the feed, under any key (the exact value above already says so for o10).
  IF v::text LIKE '%32850000-0000-4000-8000-0000000000c1%' OR v::text LIKE '%Other form%' THEN
    RAISE EXCEPTION 'F-06 FAIL: an answer to another form of the brand is in this page''s feed: %',v_unlinked;
  END IF;
  RAISE NOTICE 'F-06 PASS: never-linked orders and RSVPs print their own answers to this page''s form only, keyed order:<id> / rsvp:<id> and <version>:<question>';

  -- F-07: and nobody else. Each absent key names the rule it would break.
  FOR v_key,v_why IN SELECT * FROM (VALUES
      ('order:'||pg_temp.o(7)::text,'an order with a live person link (its answers stay under rows)'),
      ('order:'||pg_temp.o(8)::text,'an erased person''s order (detached link)'),
      ('order:'||pg_temp.o(9)::text,'a merged-away person''s order (detached link, no tombstone)'),
      ('order:'||pg_temp.o(12)::text,'a never-linked order whose email is tombstoned'),
      ('order:'||pg_temp.o(13)::text,'a never-linked order whose phone (buyer_phone_e164) is tombstoned'),
      ('order:'||pg_temp.o(14)::text,'a never-linked order whose phone (buyer_phone) is tombstoned'),
      ('order:'||pg_temp.o(15)::text,'an order with no answer of its own (its buyer''s account answer is not borrowed)'),
      ('order:'||pg_temp.o(16)::text,'a Blast reply'),
      ('order:'||pg_temp.o(17)::text,'a refunded order'),
      ('order:'||pg_temp.o(19)::text,'a pending order'),
      ('order:'||pg_temp.o(30)::text,'an order of another page'),
      ('order:'||pg_temp.o(11)::text,'an order that answered only another form of this brand'),
      ('order:'||pg_temp.o(31)::text,'a live-linked person''s second order, with no answer'),
      ('rsvp:'||pg_temp.r(27)::text,'an RSVP whose event_rsvp link is detached (merged away), with no tombstone'),
      ('rsvp:'||pg_temp.r(21)::text,'an RSVP whose email is tombstoned'),
      ('rsvp:'||pg_temp.r(22)::text,'an RSVP whose phone is tombstoned'),
      ('rsvp:'||pg_temp.r(23)::text,'a declined RSVP'),
      ('rsvp:'||pg_temp.r(24)::text,'an RSVP awaiting approval'),
      ('rsvp:'||pg_temp.r(26)::text,'a waitlisted RSVP'),
      ('rsvp:'||pg_temp.r(1)::text,'an RSVP with a live person link')) x(k,why) LOOP
    IF v_unlinked ? v_key THEN
      RAISE EXCEPTION 'F-07 FAIL: "unlinked" prints %: % = %',v_why,v_key,v_unlinked->v_key;
    END IF;
  END LOOP;
  v_expected:=ARRAY['order:'||pg_temp.o(10)::text,'order:'||pg_temp.o(18)::text,'rsvp:'||pg_temp.r(20)::text,'rsvp:'||pg_temp.r(25)::text];
  SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v_unlinked) k;
  IF v_keys IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'F-07 FAIL: "unlinked" keys % expected %',v_keys,v_expected;
  END IF;
  IF v::text LIKE '%must never print%' THEN
    RAISE EXCEPTION 'F-07 FAIL: an answer that must never print is in the feed: %',v;
  END IF;
  -- The account answer exists and would be found by the borrowing lookup.
  IF (public.brand_form_find_response(pg_temp.u(60),'order',pg_temp.o(15))).id IS NULL THEN
    RAISE EXCEPTION 'F-07 FAIL: the fixture''s account-level answer is not reachable, so the check proves nothing';
  END IF;
  RAISE NOTICE 'F-07 PASS: no live or detached link (order or RSVP), tombstoned address, borrowed, other-form, Blast, not-current or other-page answer prints';

  -- F-08: "rows" (by person) is what it was: Lia's answers by her person id, alone.
  IF v->'rows' IS DISTINCT FROM jsonb_build_object(pg_temp.pp(7)::text,jsonb_build_object('1:'||q1,'Lia: halal','1:'||q2,'Meat')) THEN
    RAISE EXCEPTION 'F-08 FAIL: rows %',v->'rows';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_unlinked) k WHERE k !~ '^(order|rsvp):[0-9a-f-]{36}$')
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v->'rows') k WHERE k !~ '^[0-9a-f-]{36}$')
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_unlinked) k JOIN public.brand_people p ON k LIKE '%'||p.id::text)
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v->'rows') a JOIN jsonb_object_keys(v_unlinked) b ON a=b) THEN
    RAISE EXCEPTION 'F-08 FAIL: a person id under "unlinked" or a roster key under "rows": %',v;
  END IF;
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v) k) IS DISTINCT FROM ARRAY['columns','formId','rows','unlinked'] THEN
    RAISE EXCEPTION 'F-08 FAIL: feed keys %',(SELECT array_agg(k) FROM jsonb_object_keys(v) k);
  END IF;
  RAISE NOTICE 'F-08 PASS: rows by person unchanged; person ids and roster keys never mix';
END;
$f06$;

-------------------------------------------------------------------------------
-- F-09 early returns.
-------------------------------------------------------------------------------
DO $f09$
DECLARE v_book uuid; v_noform uuid; v jsonb;
  c_empty constant jsonb:='{"columns":[],"rows":{},"unlinked":{}}'::jsonb;
BEGIN
  v_book:=(public.biz_export_brand_people('brand_book',NULL,'all',NULL,'name_asc','{}'::jsonb,gen_random_uuid(),pg_temp.u(10))->>'jobId')::uuid;
  v_noform:=pg_temp.f_job('all','name_asc',23);
  v:=pg_temp.f_answers(v_book);
  IF v IS DISTINCT FROM c_empty THEN RAISE EXCEPTION 'F-09 FAIL: a brand book job returns %',v; END IF;
  v:=pg_temp.f_answers(v_noform);
  IF v IS DISTINCT FROM c_empty THEN RAISE EXCEPTION 'F-09 FAIL: a page with no form returns %',v; END IF;
  v:=pg_temp.f_answers(gen_random_uuid());
  IF v IS DISTINCT FROM c_empty THEN RAISE EXCEPTION 'F-09 FAIL: an unknown job returns %',v; END IF;
  RAISE NOTICE 'F-09 PASS: a brand book job and a page with no form return empty columns, rows and unlinked';
END;
$f09$;

-------------------------------------------------------------------------------
-- F-10 end to end: the answers join the keyed rows the worker prints.
-------------------------------------------------------------------------------
DO $f10$
DECLARE v_job uuid; v_rows jsonb; v jsonb; v_key text; v_filter text;
BEGIN
  FOREACH v_filter IN ARRAY ARRAY['all','all|day='||pg_temp.u(31)::text] LOOP
    v_job:=pg_temp.f_job(v_filter,'action_priority');
    SET LOCAL ROLE service_role;
    SELECT COALESCE(jsonb_agg(e.row_data),'[]'::jsonb) INTO v_rows FROM public.issue_3281_roster_export_rows_keyed(v_job) e;
    v:=public.brand_form_roster_export_answers(v_job);
    RESET ROLE;
    IF (SELECT count(*) FROM jsonb_object_keys(v->'unlinked'))<>4 OR (SELECT count(*) FROM jsonb_object_keys(v->'rows'))<>1 THEN
      RAISE EXCEPTION 'F-10 FAIL: % answers %',v_filter,v;
    END IF;
    FOR v_key IN SELECT jsonb_object_keys(v->'unlinked') LOOP
      IF (SELECT count(*) FROM jsonb_array_elements(v_rows) x WHERE x->>'rosterKey'=v_key AND x->>'personId' IS NULL)<>1 THEN
        RAISE EXCEPTION 'F-10 FAIL: % unlinked key % is not the rosterKey of exactly one export row with no person',v_filter,v_key;
      END IF;
    END LOOP;
    FOR v_key IN SELECT jsonb_object_keys(v->'rows') LOOP
      IF (SELECT count(*) FROM jsonb_array_elements(v_rows) x WHERE x->>'personId'=v_key AND x->>'rosterKey'='person:'||v_key)<>1 THEN
        RAISE EXCEPTION 'F-10 FAIL: % rows key % is not the personId of exactly one export row',v_filter,v_key;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'F-10 PASS: every unlinked key is a keyed row with no person, every rows key a keyed row''s person';
END;
$f10$;

-------------------------------------------------------------------------------
-- F-11 defence in depth. The table's checks make an unverified, an Unknown
-- or a Blast-contact answer on an order impossible today; the feed must not
-- depend on that. With those three checks dropped (this transaction only),
-- such rows still never print.
-------------------------------------------------------------------------------
SET LOCAL lock_timeout='15s';
ALTER TABLE public.brand_form_responses
  DROP CONSTRAINT brand_form_responses_verified,
  DROP CONSTRAINT brand_form_responses_one_subject,
  DROP CONSTRAINT brand_form_responses_blast_source;
DO $f11$
DECLARE v_job uuid; v jsonb; v_keys text[]; v_expected text[];
BEGIN
  PERFORM pg_temp.f_order(21,'Una Unverified','i3285-una@example.test','+447700900121');
  PERFORM pg_temp.f_order(22,'Ugo Unknown','i3285-ugo@example.test','+447700900122');
  PERFORM pg_temp.f_order(23,'Bea Blastkey','i3285-bea@example.test','+447700900123');
  PERFORM pg_temp.f_order(24,'Vic Control','i3285-vic@example.test','+447700900124');
  INSERT INTO public.brand_form_responses(form_id,version_id,brand_id,event_id,order_id,answers,source,verified,unknown_owner,blast_contact_key)
  VALUES
    (pg_temp.u(60),pg_temp.u(62),pg_temp.u(10),pg_temp.u(21),pg_temp.o(21),'{"32850000-0000-4000-8000-0000000000a1":"Unverified: must never print"}','page',false,false,NULL),
    (pg_temp.u(60),pg_temp.u(62),pg_temp.u(10),NULL,pg_temp.o(22),'{"32850000-0000-4000-8000-0000000000a1":"Unknown: must never print"}','page',true,true,NULL),
    (pg_temp.u(60),pg_temp.u(62),pg_temp.u(10),NULL,pg_temp.o(23),'{"32850000-0000-4000-8000-0000000000a1":"Blast key: must never print"}','page',true,false,'i3285-blast-key'),
    (pg_temp.u(60),pg_temp.u(62),pg_temp.u(10),pg_temp.u(21),pg_temp.o(24),'{"32850000-0000-4000-8000-0000000000a1":"Vic: control"}','page',true,false,NULL);
  v_job:=pg_temp.f_job('all','name_desc');
  v:=pg_temp.f_answers(v_job);
  v_expected:=ARRAY['order:'||pg_temp.o(10)::text,'order:'||pg_temp.o(18)::text,'order:'||pg_temp.o(24)::text,
    'rsvp:'||pg_temp.r(20)::text,'rsvp:'||pg_temp.r(25)::text];
  SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v->'unlinked') k;
  IF v_keys IS DISTINCT FROM v_expected OR v::text LIKE '%must never print%' THEN
    RAISE EXCEPTION 'F-11 FAIL: an unverified, Unknown or Blast-contact answer printed: %',v->'unlinked';
  END IF;
  IF v->'unlinked'->('order:'||pg_temp.o(24)::text) IS DISTINCT FROM '{"2:32850000-0000-4000-8000-0000000000a1":"Vic: control"}'::jsonb THEN
    RAISE EXCEPTION 'F-11 FAIL: the control order (same shape, verified) should print: %',v->'unlinked';
  END IF;
  RAISE NOTICE 'F-11 PASS: unverified, Unknown and Blast-contact answers never print, even where the table would allow them';
END;
$f11$;

-------------------------------------------------------------------------------
-- F-12 links are detached, never deleted, by every migration.
-------------------------------------------------------------------------------
DO $f12$
BEGIN
  IF current_setting('t3285.migrations') !~ '^[0-9]+$' OR current_setting('t3285.migrations')::integer<100 THEN
    RAISE EXCEPTION 'F-12 FAIL: could not read supabase/migrations (run from the repository root): found "%" files',current_setting('t3285.migrations');
  END IF;
  IF current_setting('t3285.link_deletes')<>'0' THEN
    RAISE EXCEPTION 'F-12 FAIL: % migration file(s) DELETE FROM brand_person_source_links. The export''s privacy rule (I-3281-ROSTER-EXPORT-NO-RECORD-ANSWERS) reads a detached link as "this guest once had a record"; a deleted link would let an erased guest''s answers print. Detach instead, or change that rule first.',current_setting('t3285.link_deletes');
  END IF;
  RAISE NOTICE 'F-12 PASS: none of % migration files deletes from brand_person_source_links',current_setting('t3285.migrations');
END;
$f12$;

-------------------------------------------------------------------------------
-- F-13 the keyed feed refuses what the old feed refuses, the same way.
-------------------------------------------------------------------------------
DO $f13$
DECLARE v_book uuid; v_job uuid; v_sig text; v_case text; v_id uuid; v_state text; v_message text; v_count bigint;
  v_roster bigint;
BEGIN
  v_book:=(public.biz_export_brand_people('brand_book',NULL,'all',NULL,'name_asc','{}'::jsonb,gen_random_uuid(),pg_temp.u(10))->>'jobId')::uuid;
  v_job:=pg_temp.f_job('all','name_asc');
  -- The roster as the list reads it now (27 rows and F-11's four orders).
  v_roster:=jsonb_array_length(pg_temp.f_list('all','name_asc',100));
  IF v_roster<>31 THEN RAISE EXCEPTION 'F-13 FAIL: the roster has % rows, expected 31',v_roster; END IF;
  IF (SELECT j.export_kind FROM public.brand_people_export_jobs j WHERE j.id=v_book) IS DISTINCT FROM 'brand_book' THEN
    RAISE EXCEPTION 'F-13 FAIL: the fixture''s brand book job is not one';
  END IF;
  -- Export is on for this brand: both feeds answer with every roster row.
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_rows_keyed','public.biz_offering_guest_roster_export_rows'] LOOP
    EXECUTE format('SELECT count(*) FROM %s($1)',v_sig) INTO v_count USING v_job;
    IF v_count<>v_roster THEN RAISE EXCEPTION 'F-13 FAIL: % returns % rows while export is on',v_sig,v_count; END IF;
  END LOOP;
  -- A brand book job and an unknown job: export_job_not_found (P0002).
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_rows_keyed','public.biz_offering_guest_roster_export_rows'] LOOP
    FOR v_case,v_id IN SELECT * FROM (VALUES ('a brand book job',v_book),('an unknown job',gen_random_uuid())) c(what,id) LOOP
      v_state:='no error'; v_message:=NULL;
      BEGIN
        SET LOCAL ROLE service_role;
        EXECUTE format('SELECT count(*) FROM %s($1)',v_sig) INTO v_count USING v_id;
      EXCEPTION WHEN OTHERS THEN v_state:=SQLSTATE; v_message:=SQLERRM;
      END;
      RESET ROLE;
      IF v_state<>'P0002' OR v_message IS DISTINCT FROM 'export_job_not_found' THEN
        RAISE EXCEPTION 'F-13 FAIL: % given % must refuse with P0002 export_job_not_found, got % %',v_sig,v_case,v_state,v_message;
      END IF;
    END LOOP;
  END LOOP;
  -- Export switched off for the brand (its rollout phase is below bulk
  -- actions): guest_roster_export_disabled (42501), from the keyed feed, the
  -- old feed and the worker's entry point.
  INSERT INTO public.guest_roster_brand_rollouts(brand_id,phase) VALUES (pg_temp.u(10),'single_actions');
  IF (public.biz_guest_roster_rollout(pg_temp.u(10))->>'exportEnabled')::boolean THEN
    RAISE EXCEPTION 'F-13 FAIL: the fixture did not switch export off';
  END IF;
  FOREACH v_sig IN ARRAY ARRAY['public.issue_3281_roster_export_rows_keyed','public.biz_offering_guest_roster_export_rows',
      'public.biz_brand_people_export_rows'] LOOP
    v_state:='no error'; v_message:=NULL;
    BEGIN
      SET LOCAL ROLE service_role;
      EXECUTE format('SELECT count(*) FROM %s($1)',v_sig) INTO v_count USING v_job;
    EXCEPTION WHEN OTHERS THEN v_state:=SQLSTATE; v_message:=SQLERRM;
    END;
    RESET ROLE;
    IF v_state<>'42501' OR v_message IS DISTINCT FROM 'guest_roster_export_disabled' THEN
      RAISE EXCEPTION 'F-13 FAIL: % must refuse a brand with export off with 42501 guest_roster_export_disabled, got % %',v_sig,v_state,v_message;
    END IF;
  END LOOP;
  DELETE FROM public.guest_roster_brand_rollouts WHERE brand_id=pg_temp.u(10);
  EXECUTE 'SELECT count(*) FROM public.issue_3281_roster_export_rows_keyed($1)' INTO v_count USING v_job;
  IF v_count<>v_roster THEN RAISE EXCEPTION 'F-13 FAIL: the keyed feed did not come back once export was on again: %',v_count; END IF;
  RAISE NOTICE 'F-13 PASS: the keyed feed refuses a brand book job, an unknown job (P0002) and a brand with export off (42501) exactly as the old feed does';
END;
$f13$;

-------------------------------------------------------------------------------
-- F-14 the never-linked probe is an index probe. The link table grows with
-- every guest of every brand; the two older indexes cover live links only,
-- so without brand_person_source_links_any_source_idx each answer on a page
-- would read the whole table. 5,000 detached links for a throwaway person of
-- the other brand stand in for that table (triggers off: these rows are no
-- one's roster). Last in the file, because ANALYZE changes the planner's
-- numbers for the rest of the transaction.
-------------------------------------------------------------------------------
INSERT INTO public.brand_people(id,brand_id,display_name) VALUES (pg_temp.pp(99),pg_temp.u(11),'Issue 3285 Filler');
SELECT set_config('session_replication_role','replica',true);
INSERT INTO public.brand_person_source_links(brand_id,brand_person_id,source_kind,source_id,link_method,
  source_occurred_at,detached_at)
SELECT pg_temp.u(11),pg_temp.pp(99),CASE WHEN n%2=0 THEN 'order' ELSE 'event_rsvp' END,gen_random_uuid(),
  'historical_safe_match',now(),now()
FROM generate_series(1,5000) n;
SELECT set_config('session_replication_role','origin',true);
ANALYZE public.brand_person_source_links;
DO $f14$
DECLARE v_line text; v_plan text; v_kind text; v_id uuid;
BEGIN
  IF current_setting('enable_seqscan')<>'on' OR current_setting('enable_indexscan')<>'on' THEN
    RAISE EXCEPTION 'F-14 FAIL: the planner must be left to choose (enable_seqscan %, enable_indexscan %)',
      current_setting('enable_seqscan'),current_setting('enable_indexscan');
  END IF;
  IF (SELECT count(*) FROM public.brand_person_source_links l WHERE l.brand_person_id=pg_temp.pp(99) AND l.detached_at IS NOT NULL)<>5000 THEN
    RAISE EXCEPTION 'F-14 FAIL: the filler links were not written';
  END IF;
  -- The probe as brand_form_roster_export_answers writes it, for an order
  -- that never had a link (o10), one whose link is detached (o9), and the
  -- merged-away RSVP (r27).
  FOR v_kind,v_id IN SELECT * FROM (VALUES ('order',pg_temp.o(10)),('order',pg_temp.o(9)),('event_rsvp',pg_temp.r(27))) p(kind,id) LOOP
    v_plan:='';
    FOR v_line IN EXECUTE format('EXPLAIN SELECT 1 FROM public.brand_person_source_links l WHERE l.source_kind = %L AND l.source_id = %L',v_kind,v_id) LOOP
      v_plan:=v_plan||v_line||E'\n';
    END LOOP;
    IF strpos(v_plan,'brand_person_source_links_any_source_idx')=0 OR v_plan ~ 'Seq Scan on (public\.)?brand_person_source_links' THEN
      RAISE EXCEPTION 'F-14 FAIL: the never-linked probe (% %) does not use brand_person_source_links_any_source_idx: %',v_kind,v_id,v_plan;
    END IF;
  END LOOP;
  -- And the probe finds what rule 2 needs: the detached link, not only live ones.
  IF NOT EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.source_kind='order' AND l.source_id=pg_temp.o(9))
     OR EXISTS (SELECT 1 FROM public.brand_person_source_links l WHERE l.source_kind='order' AND l.source_id=pg_temp.o(10)) THEN
    RAISE EXCEPTION 'F-14 FAIL: the probe misreads the fixture';
  END IF;
  RAISE NOTICE 'F-14 PASS: the never-linked probe uses brand_person_source_links_any_source_idx, with no sequential scan of the link table';
END;
$f14$;

ROLLBACK;
