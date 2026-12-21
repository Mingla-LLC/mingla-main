-- #4943 step B slice B5 (20290311034943): public search reconciles what changed.
--
--   B5-1  the trigger table list is pinned, and every table the search readers
--         read is in it (parsed from the live function bodies).
--   B5-2  a new qualifying brand + event queues dirty rows; in shadow mode the
--         scoped dry run decides exactly what the full reconcile writes, and the
--         shadow counters count the agreement (missed = extra = mismatch = 0).
--   B5-3  no change -> nothing scanned: an empty queue decides nothing and
--         calls no search reader.
--   B5-4  edit event -> dirty row -> the live scoped run refreshes the page under
--         the new token; a full reconcile run afterwards changes nothing (same
--         decision). Deleting the event removes it and its brand.
--   B5-5  the clock: a sale window that opened since the last run promotes the
--         event with nothing queued (Class C keeps a clock).
--   B5-6  writes that cannot change a page queue nothing (draft event,
--         hidden ticket tier sale counter, account column other than deleted_at,
--         place with no venue).
--   B5-7  a failing entity goes back on the queue with its age, and the monitor
--         names its page once it is older than the limit.
--   B5-8  an idle live run is cheap (no reader call, under 25 ms on average).
--   B5-9  jobs and registry: the minute job calls the dirty version, the sweep
--         runs at 03:13, the registry has no drift for either.
--   B5-10 the race: a write made while an open run holds the pending row (a
--         second session over dblink) appends its own row instead of being
--         absorbed by a claim that read older state; and the starvation case:
--         while a sale transaction stays open on an entity, the run still takes
--         that entity's committed row in one run, without waiting, and the
--         open sale's own row appears when it commits.
--   B5-11 shadow noise: a full-reconcile back-off (readiness_incomplete) counts
--         as raced and a page moved by a write committed during the run counts
--         as moving; neither counts as a disagreement.
--   B5-12 shadow health: a page whose full reconcile keeps erroring stays
--         queued with its first age, and job 85's monitor names it.
--   B5-13 sustained sales: a page that races (its source moves under the write)
--         is fresh work, not an old one: job 85 stays quiet about it while
--         naming a poisoned page beside it; 15 raced runs in a row do page; the
--         first run it converges takes it off the queue.
--   B5-14 an already-indexed page whose every write fails (the refresh after an
--         edit is poisoned): in SHADOW the full reconcile's error keeps it
--         queued with its first age across runs and job 85 names it; then the
--         same in LIVE (the scoped write fails); unpoisoned, one run clears it.
--
-- MINGLA-INVARIANT: I-4943-B5-SEARCH-DIRTY-COVERS-READERS | issue #4943 | every table read by public_search_source_facts, public_search_source_is_search_ready and the #3197 candidate query carries a public search dirty trigger; the minute job decides only queued or time-due entities, and while the switch is off the unchanged full reconcile still writes every minute.
--
-- FAILS-ON-REVERT: without 20290311034943 the queue, the dirty function and the
-- triggers do not exist and B5-1 fails first. Drop any one trigger and B5-1
-- fails; make the scoped run ignore the queue and B5-2/B5-4 fail; remove the
-- time crossing and B5-5 fails.
--
-- One transaction + ROLLBACK. Fixture ids 49435000-, emails example.test.

\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink;
BEGIN;

-- Hold the reconcile lock for the whole suite so the background cron run
-- never interleaves (every call below re-enters it).
SELECT pg_advisory_xact_lock(hashtext('issue_3197_public_search_reconcile'));
UPDATE public.public_search_dirty_state SET watermark = now() WHERE id;
DELETE FROM public.public_search_dirty;
SET LOCAL track_functions = 'all';

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B5 FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION pg_temp.live(p_on boolean) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.admin_config(key, value) VALUES ('issue_4943_public_search_dirty_live', to_jsonb(p_on))
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
$f$;

CREATE FUNCTION pg_temp.reader_calls() RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(pg_stat_get_xact_function_calls('public.public_search_source_facts(text,text)'::regprocedure), 0)
       + COALESCE(pg_stat_get_xact_function_calls('public.issue_3197_public_search_decide(text,uuid)'::regprocedure), 0);
$f$;

CREATE FUNCTION pg_temp.anon(p_path text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claim.role','anon',true);
  EXECUTE 'SELECT public.resolve_public_search_document($1)' INTO v USING p_path;
  RESET ROLE;
  RETURN v;
END
$f$;

CREATE FUNCTION pg_temp.brand(p_stem int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT ('49435000-0000-4000-8000-' || lpad((p_stem*100)::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.event(p_stem int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT ('49435000-0000-4000-8000-' || lpad((p_stem*100+1)::text,12,'0'))::uuid $$;

-- A brand with one ticketed event; the ticket's sale opens at p_sale_start.
CREATE FUNCTION pg_temp.fixture(p_stem int, p_slug text, p_sale_start timestamptz) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.brands(id,account_id,name,slug,description,kind,cover_media_url,cover_media_type,
    claim_status,default_currency,pricing_currency,created_at,updated_at)
  VALUES (pg_temp.brand(p_stem),'49435000-0000-4000-8000-000000000001','Issue 4943 B5 '||p_slug,p_slug,
    'A real public host description with enough useful detail for explorers to understand this organizer.',
    'popup','https://images.example.test/'||p_slug||'.jpg','image','none','USD','usd',
    now()-interval '1 hour',now()-interval '1 hour');
  INSERT INTO public.events(id,brand_id,created_by,title,description,slug,event_type,visibility,status,timezone,
    location_text,is_online,city,cover_media_url,cover_media_type,theme,published_at,updated_at)
  VALUES (pg_temp.event(p_stem),pg_temp.brand(p_stem),'49435000-0000-4000-8000-000000000001',
    'Issue 4943 B5 Show '||p_stem,'A ticketed show with enough detail to pass every #2986 content rule.',
    'show-'||p_stem,'event','public','scheduled','UTC','Downtown Durham',false,'Durham',
    'https://images.example.test/show-'||p_stem||'.jpg','image','{}',now(),now()-interval '1 hour');
  INSERT INTO public.event_dates(event_id,start_at,end_at,is_master,timezone,updated_at)
  VALUES (pg_temp.event(p_stem),now()+interval '7 day',now()+interval '7 day 3 hour',true,'UTC',now()-interval '1 hour');
  INSERT INTO public.ticket_types(event_id,name,price_cents,currency,quantity_total,is_free,available_online,
    sale_start_at,updated_at)
  VALUES (pg_temp.event(p_stem),'General admission',2500,'USD',100,false,true,p_sale_start,now()-interval '1 hour');
END
$f$;

INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at) VALUES
  ('49435000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000000','authenticated','authenticated','b5-i4943@example.test','x',now(),now());
INSERT INTO public.creator_accounts(id) VALUES ('49435000-0000-4000-8000-000000000001');

-- ---------------------------------------------------------------------------
-- B5-1 the trigger table list, pinned, and covering every table the readers read
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  (SELECT array_agg(DISTINCT c.relname::text ORDER BY c.relname::text)
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE NOT t.tgisinternal AND t.tgfoid = 'public.issue_4943_public_search_mark_dirty()'::regprocedure)
  = ARRAY['brands','creator_accounts','event_dates','events','experience_stops','place_pool',
          'public_search_documents','ticket_types','venue_listings'],
  'B5-1a the search dirty triggers sit on exactly the nine pinned tables');
SELECT pg_temp.ok(
  (SELECT count(*) FROM pg_trigger t
    WHERE NOT t.tgisinternal AND t.tgfoid = 'public.issue_4943_public_search_mark_dirty()'::regprocedure
      AND t.tgenabled = 'O') = 18,
  'B5-1b all 18 triggers are enabled (insert/delete and update, per table)');
-- Every public table named in the reader bodies is covered (reader-only
-- helpers excluded: the documents table itself is covered by the operator
-- trigger).
SELECT pg_temp.ok(NOT EXISTS (
  SELECT 1
    FROM (SELECT DISTINCT (regexp_matches(pg_get_functiondef(f::regprocedure),
                   'public\.([a-z_]+)\s+[a-z]{1,4}\b', 'g'))[1] AS tbl
            FROM unnest(ARRAY['public.public_search_source_facts(text,text)',
                              'public.public_search_source_is_search_ready(text,uuid)',
                              'public.issue_4420_experience_venue_line(uuid,jsonb)',
                              'public.issue_3197_public_search_decide(text,uuid)']) f) r
   WHERE to_regclass('public.' || r.tbl) IS NOT NULL
     AND (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.' || r.tbl)) IN ('r','p')
     AND r.tbl NOT IN ('brands','creator_accounts','event_dates','events','experience_stops','place_pool',
                       'public_search_documents','ticket_types','venue_listings')),
  'B5-1c no table read by the search readers is missing a dirty trigger');

-- ---------------------------------------------------------------------------
-- B5-2 shadow: queue, dry run, full write, compare
-- ---------------------------------------------------------------------------
SELECT pg_temp.live(false);
SELECT pg_temp.fixture(1, 'i4943b5one', now() - interval '1 day');
SELECT pg_temp.ok(
  EXISTS (SELECT 1 FROM public.public_search_dirty WHERE kind = 'brand' AND entity_id = pg_temp.brand(1))
  AND EXISTS (SELECT 1 FROM public.public_search_dirty WHERE kind = 'event' AND entity_id = pg_temp.event(1)),
  'B5-2a creating a brand and its event queues both');
SELECT pg_temp.ok(
  (SELECT count(*) FROM public.public_search_dirty WHERE entity_id = pg_temp.event(1)) = 1,
  'B5-2b the event is queued once although four rows were written for it');

CREATE TEMP TABLE b5_run(label text PRIMARY KEY, r jsonb) ON COMMIT DROP;
-- This hour's shared counters before the suite writes (cron runs may have
-- written the same bucket); B5-2f reads only the suite's own increments.
CREATE TEMP TABLE b5_bucket ON COMMIT DROP AS
  SELECT COALESCE((SELECT to_jsonb(s) FROM public.public_search_dirty_shadow s
                    WHERE s.bucket = date_trunc('hour', now())),
                  '{"runs":0,"agree":0,"missed":0,"extra":0,"mismatch":0}'::jsonb) AS b;
INSERT INTO b5_run VALUES ('shadow1', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok((SELECT r->>'mode' FROM b5_run WHERE label = 'shadow1') = 'shadow', 'B5-2c the switch is off: shadow mode');
SELECT pg_temp.ok(
  (SELECT (r->'compare'->>'missed')::int = 0 AND (r->'compare'->>'extra')::int = 0
      AND (r->'compare'->>'mismatch')::int = 0 AND (r->'compare'->>'agree')::int >= 2
      AND (r->'scoped'->>'promoted')::int = 2 AND (r->'full'->>'promoted')::int >= 2
     FROM b5_run WHERE label = 'shadow1'),
  'B5-2d the dry run decided the same two promotions the full reconcile wrote');
SELECT pg_temp.ok(
  (SELECT count(*) FROM public.public_search_documents
    WHERE canonical_path IN ('/b/i4943b5one', '/e/i4943b5one/show-1') AND lifecycle_state = 'search_ready') = 2,
  'B5-2e in shadow mode the full reconcile still writes');
SELECT pg_temp.ok(
  (SELECT s.runs - (b.b->>'runs')::int = 1
      AND s.agree - (b.b->>'agree')::int = (r.r->'compare'->>'agree')::int
      AND s.agree - (b.b->>'agree')::int >= 2
      AND s.missed - (b.b->>'missed')::int = 0 AND s.extra - (b.b->>'extra')::int = 0
      AND s.mismatch - (b.b->>'mismatch')::int = 0
     FROM public.public_search_dirty_shadow s, b5_bucket b, b5_run r
    WHERE s.bucket = date_trunc('hour', now()) AND r.label = 'shadow1'),
  'B5-2f the suite''s own shadow run added exactly its agreement and no disagreement to the hour''s counters');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.public_search_dirty), 'B5-2g the run drained the queue');

-- A missed page is counted: a document changed behind the queue's back.
UPDATE public.public_search_documents SET review_due_at = now() + interval '1 hour'
 WHERE canonical_path = '/e/i4943b5one/show-1';
DELETE FROM public.public_search_dirty;
INSERT INTO b5_run VALUES ('shadow2', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT (r->'compare'->>'missed')::int = 0 AND (r->'scoped'->>'refreshed')::int = 1
     FROM b5_run WHERE label = 'shadow2'),
  'B5-2h a document inside the 24 h review window is due work, refreshed by both');

-- ---------------------------------------------------------------------------
-- B5-3 no change -> nothing scanned
-- ---------------------------------------------------------------------------
SELECT pg_temp.live(true);
CREATE TEMP TABLE b5_calls(n bigint) ON COMMIT DROP;
INSERT INTO b5_calls SELECT pg_temp.reader_calls();
INSERT INTO b5_run VALUES ('idle1', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT r->>'mode' = 'live' AND (r->>'entities')::int = 0 AND (r->'scoped'->>'rows')::int = 0
      AND (r->'scoped'->>'candidates')::int = 0 AND r->'full' = 'null'::jsonb
     FROM b5_run WHERE label = 'idle1')
  AND pg_temp.reader_calls() = (SELECT n FROM b5_calls),
  'B5-3 an empty queue scans no document, no candidate and calls no search reader');

-- ---------------------------------------------------------------------------
-- B5-4 edit -> dirty -> live refresh; the full reconcile then agrees (no-op)
-- ---------------------------------------------------------------------------
-- (updated_at is stamped now(), an hour after the fixture's: the token moves.
-- No ALTER TABLE here: B5-10's second session must not wait on a table lock.)
UPDATE public.events SET description = 'A ticketed show, edited, with enough detail to pass every #2986 content rule.'
 WHERE id = pg_temp.event(1);
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_dirty WHERE kind = 'event' AND entity_id = pg_temp.event(1)),
  'B5-4a editing the event queues it');
SELECT pg_temp.ok((pg_temp.anon('/e/i4943b5one/show-1'))->>'state' = 'stale',
  'B5-4b the moved token makes the page stale until reconciled');
INSERT INTO b5_run VALUES ('edit', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT (r->'scoped'->>'refreshed')::int >= 1 AND (r->'scoped'->>'promoted')::int = 0 FROM b5_run WHERE label = 'edit')
  AND (pg_temp.anon('/e/i4943b5one/show-1'))->>'state' = 'search_ready',
  'B5-4c the live scoped run refreshed the page under the new token');
INSERT INTO b5_run VALUES ('full_after_edit', public.issue_3197_reconcile_public_search());
SELECT pg_temp.ok(
  (SELECT (r->>'promoted')::int + (r->>'refreshed')::int + (r->>'rebound')::int
          + (r->>'demoted')::int + (r->>'cleared')::int = 0
     FROM b5_run WHERE label = 'full_after_edit'),
  'B5-4d a full reconcile right after changes nothing: the scoped run made the same decisions');

DELETE FROM public.public_search_dirty;
UPDATE public.events SET deleted_at = now() WHERE id = pg_temp.event(1);
INSERT INTO b5_run VALUES ('delete', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM public.public_search_documents
               WHERE canonical_path IN ('/b/i4943b5one', '/e/i4943b5one/show-1')),
  'B5-4e deleting the event removes its page and its brand''s (no indexable inventory left)');
INSERT INTO b5_run VALUES ('full_after_delete', public.issue_3197_reconcile_public_search());
SELECT pg_temp.ok(
  (SELECT (r->>'promoted')::int + (r->>'demoted')::int + (r->>'cleared')::int = 0
     FROM b5_run WHERE label = 'full_after_delete'),
  'B5-4f the full reconcile agrees after the delete');

-- ---------------------------------------------------------------------------
-- B5-5 the clock: a sale window opened since the last run, nothing queued
-- ---------------------------------------------------------------------------
SELECT pg_temp.fixture(2, 'i4943b5two', now() - interval '20 minutes');
DELETE FROM public.public_search_dirty;
UPDATE public.public_search_dirty_state SET watermark = now() - interval '30 minutes' WHERE id;
INSERT INTO b5_run VALUES ('clock', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT (r->>'queued')::int = 0 AND (r->>'crossed')::int >= 1 FROM b5_run WHERE label = 'clock')
  AND (SELECT count(*) FROM public.public_search_documents
        WHERE canonical_path IN ('/b/i4943b5two', '/e/i4943b5two/show-2') AND lifecycle_state = 'search_ready') = 2,
  'B5-5 a sale window that opened since the last run promotes the event and its brand with nothing queued');
SELECT pg_temp.ok((SELECT watermark = now() FROM public.public_search_dirty_state WHERE id),
  'B5-5b the run advanced the watermark');

-- ---------------------------------------------------------------------------
-- B5-6 writes that cannot change a page queue nothing
-- ---------------------------------------------------------------------------
DELETE FROM public.public_search_dirty;
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,quantity_total,is_free,available_online,is_hidden)
VALUES ('49435000-0000-4000-8000-000000009001',pg_temp.event(2),'Hidden comp',0,'USD',10,true,true,true);
DELETE FROM public.public_search_dirty;
UPDATE public.ticket_types SET sold_count = sold_count + 1 WHERE id = '49435000-0000-4000-8000-000000009001';
UPDATE public.events SET status = 'draft' WHERE id = pg_temp.event(2);
DELETE FROM public.public_search_dirty;
UPDATE public.events SET rsvp_capacity = 50 WHERE id = pg_temp.event(2);
UPDATE public.creator_accounts SET updated_at = now() - interval '1 minute'
 WHERE id = '49435000-0000-4000-8000-000000000001';
UPDATE public.place_pool SET updated_at = updated_at
 WHERE id = (SELECT p.id FROM public.place_pool p
              WHERE NOT EXISTS (SELECT 1 FROM public.venue_listings v WHERE v.place_pool_id = p.id) LIMIT 1);
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.public_search_dirty),
  'B5-6 a hidden tier sale, a draft event edit, an account column and an unlinked place queue nothing');
UPDATE public.events SET status = 'scheduled' WHERE id = pg_temp.event(2);
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = pg_temp.event(2)),
  'B5-6b publishing the event again queues it');

-- ---------------------------------------------------------------------------
-- B5-7 a failing entity is re-queued with its age; the monitor names its page
-- ---------------------------------------------------------------------------
SELECT pg_temp.fixture(3, 'i4943b5three', now() - interval '1 day');
CREATE FUNCTION public.t4943b5_poison() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 't4943b5_poisoned_write' USING ERRCODE = 'P0001'; END
$f$;
CREATE TRIGGER t4943b5_poison BEFORE INSERT OR UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000301')
  EXECUTE FUNCTION public.t4943b5_poison();
UPDATE public.public_search_dirty SET queued_at = now() - interval '9 minutes';
INSERT INTO b5_run VALUES ('poison', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT (r->>'requeued')::int >= 1 FROM b5_run WHERE label = 'poison')
  AND EXISTS (SELECT 1 FROM public.public_search_dirty
               WHERE entity_id = pg_temp.event(3) AND queued_at = now() - interval '9 minutes')
  AND EXISTS (SELECT 1 FROM public.public_search_documents WHERE canonical_path = '/b/i4943b5three'),
  'B5-7a the poisoned event is re-queued with its original age; its brand still promoted');
DO $b57$
DECLARE v_raised text;
BEGIN
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('issue_3197_public_search_diverged' IN v_raised) = 1
    AND position('/e/i4943b5three/show-3' IN v_raised) > 0,
    'B5-7b the monitor raises naming the stuck page: ' || COALESCE(v_raised, '<no raise>'));
END
$b57$;
DROP TRIGGER t4943b5_poison ON public.public_search_documents;
DROP FUNCTION public.t4943b5_poison();
INSERT INTO b5_run VALUES ('recover', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  EXISTS (SELECT 1 FROM public.public_search_documents WHERE canonical_path = '/e/i4943b5three/show-3')
  AND (public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes')->>'converged')::boolean,
  'B5-7c once the write works the next run promotes it and the monitor clears');

-- ---------------------------------------------------------------------------
-- B5-8 an idle live run is cheap
-- ---------------------------------------------------------------------------
DELETE FROM public.public_search_dirty;
UPDATE public.public_search_documents SET review_due_at = now() + interval '40 hours'
 WHERE change_source = 'issue_3197_auto_policy' AND review_due_at <= now() + interval '24 hours';
DO $b58$
DECLARE
  v_t0 timestamptz;
  v_calls bigint := pg_temp.reader_calls();
  v_ms numeric;
  v jsonb;
BEGIN
  v_t0 := clock_timestamp();
  FOR i IN 1..20 LOOP
    v := public.issue_3197_reconcile_public_search_dirty();
    IF (v->>'entities')::int <> 0 THEN RAISE EXCEPTION 'T4943B5 FAIL: B5-8 idle run had work: %', v; END IF;
  END LOOP;
  v_ms := extract(epoch FROM clock_timestamp() - v_t0) * 1000 / 20;
  PERFORM pg_temp.ok(v_ms < 25 AND pg_temp.reader_calls() = v_calls,
    format('B5-8 an idle live run averages %s ms (< 25) and calls no reader', round(v_ms, 2)));
END
$b58$;

-- ---------------------------------------------------------------------------
-- B5-9 jobs and registry
-- ---------------------------------------------------------------------------
SELECT pg_temp.ok(
  (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_reconcile' AND active
     AND schedule = '* * * * *' AND command = 'SELECT public.issue_3197_reconcile_public_search_dirty();') = 1
  AND (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_full_sweep' AND active
     AND schedule = '13 3 * * *' AND command = 'SELECT public.issue_3197_reconcile_public_search_full_sweep();') = 1
  AND (SELECT count(*) FROM cron.job WHERE jobname = 'issue_3197_public_search_converged' AND active
     AND schedule = '4,14,24,34,44,54 * * * *' AND command = 'SELECT public.issue_3197_assert_public_search_converged();') = 1,
  'B5-9a the minute job calls the dirty version, the sweep runs at 03:13, job 85 is unchanged');
SELECT pg_temp.ok(NOT EXISTS (
  SELECT 1 FROM public.issue_4943_cron_registry_drift()
   WHERE jobname IN ('issue_3197_public_search_reconcile', 'issue_3197_public_search_full_sweep',
                     'issue_3197_public_search_converged')),
  'B5-9b the cron registry has no drift for the three search jobs');
SELECT pg_temp.ok(
  (SELECT value FROM public.admin_config WHERE key = 'issue_4943_public_search_dirty_live') IS NOT NULL,
  'B5-9c the switch row exists');
INSERT INTO b5_run VALUES ('sweep', public.issue_3197_reconcile_public_search_full_sweep());
SELECT pg_temp.ok(
  (SELECT (r->>'corrections')::int FROM b5_run WHERE label = 'sweep') = 0
  AND (SELECT last_full_sweep_at = now() FROM public.public_search_dirty_state WHERE id),
  'B5-9d the full sweep after live runs corrects nothing and stamps its success');

-- ---------------------------------------------------------------------------
-- B5-10 the race (second session over dblink)
-- ---------------------------------------------------------------------------
DELETE FROM public.public_search_dirty;
DO $b510$
DECLARE
  -- TCP loopback: the image trusts 127.0.0.1, while its unix socket asks
  -- supabase_admin for a password.
  v_conn text := format('dbname=%L user=%L host=127.0.0.1 port=%L', current_database(), current_user, current_setting('port'));
  v_e uuid := pg_temp.event(2);
  v_x bigint;
  v_y bigint;
BEGIN
  PERFORM dblink_connect('t4943b5_w', v_conn);
  PERFORM dblink_connect('t4943b5_r', v_conn);
  -- The first edit's pending row, committed.
  SELECT t.x INTO v_x FROM dblink('t4943b5_w', format(
    'INSERT INTO public.public_search_dirty(kind, entity_id) VALUES (%L, %L) RETURNING id', 'event', v_e)) AS t(x bigint);
  -- An open run has claimed it (the claim is FOR UPDATE, then DELETE).
  PERFORM dblink_exec('t4943b5_r', 'BEGIN');
  PERFORM * FROM dblink('t4943b5_r', format(
    'SELECT id::text FROM public.public_search_dirty WHERE id = %s FOR UPDATE', v_x)) AS t(x text);
  -- The second edit, in this session, while that run is open.
  UPDATE public.events SET title = 'Issue 4943 B5 Show 2, renamed during a run' WHERE id = v_e;
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = v_e AND id <> v_x),
    'B5-10a an edit made while a run holds the pending row appends its own row (never absorbed by the claim)');
  PERFORM dblink_exec('t4943b5_r', 'ROLLBACK');
  PERFORM dblink_exec('t4943b5_w', format('DELETE FROM public.public_search_dirty WHERE id = %s', v_x));

  -- With no claim open, a further edit is deduplicated against the pending row.
  UPDATE public.events SET title = 'Issue 4943 B5 Show 2, renamed again' WHERE id = v_e;
  PERFORM pg_temp.ok((SELECT count(*) FROM public.public_search_dirty WHERE entity_id = v_e) = 1,
    'B5-10b an edit with no run open merges into the one pending row');

  -- Starvation: a sale transaction stays open on an entity while a run goes.
  -- A committed account (other sessions cannot see this suite's fixtures)
  -- with a committed pending row, then an open write on it in session r.
  PERFORM dblink_exec('t4943b5_w', $w$
    DELETE FROM public.creator_accounts WHERE id = '49435000-0000-4000-8000-00000000fff1';
    DELETE FROM auth.users WHERE id = '49435000-0000-4000-8000-00000000fff1';
    INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at) VALUES
      ('49435000-0000-4000-8000-00000000fff1','00000000-0000-0000-0000-000000000000','authenticated',
       'authenticated','b5-starve-i4943@example.test','x',now(),now());
    INSERT INTO public.creator_accounts(id) VALUES ('49435000-0000-4000-8000-00000000fff1');$w$);
  SELECT t.x INTO v_y FROM dblink('t4943b5_w',
    'INSERT INTO public.public_search_dirty(kind, entity_id) VALUES (''account'', ''49435000-0000-4000-8000-00000000fff1'') RETURNING id')
    AS t(x bigint);
  PERFORM dblink_exec('t4943b5_r', 'BEGIN');
  PERFORM dblink_exec('t4943b5_r',
    'UPDATE public.creator_accounts SET deleted_at = now() WHERE id = ''49435000-0000-4000-8000-00000000fff1''');
  -- A run that waited for the open write would hang here (the writer is this
  -- suite's other session); the timeout turns that into a failure.
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM public.issue_3197_reconcile_public_search_dirty();
  PERFORM set_config('lock_timeout', '0', true);
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.public_search_dirty WHERE id = v_y)
      AND NOT EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = v_e),
    'B5-10c with a write open on the entity, the run still takes its committed row in one run, without waiting');
  PERFORM dblink_exec('t4943b5_r', 'COMMIT');
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_dirty
                              WHERE entity_id = '49435000-0000-4000-8000-00000000fff1'
                                AND queued_at > clock_timestamp() - interval '1 minute'),
    'B5-10d the open write''s own row appears when it commits, with a fresh age (no edit lost, no churned age)');
  -- Clean up what the other sessions committed. The row this suite's run took
  -- stays locked by it (and comes back at ROLLBACK as an inert row for a
  -- deleted account, taken by the next run), so it is skipped, not waited on.
  PERFORM dblink_exec('t4943b5_w', $w$
    DELETE FROM public.public_search_dirty WHERE id IN (
      SELECT id FROM public.public_search_dirty
       WHERE entity_id = '49435000-0000-4000-8000-00000000fff1' FOR UPDATE SKIP LOCKED);
    DELETE FROM public.creator_accounts WHERE id = '49435000-0000-4000-8000-00000000fff1';
    DELETE FROM auth.users WHERE id = '49435000-0000-4000-8000-00000000fff1';$w$);
  PERFORM dblink_disconnect('t4943b5_r');
  PERFORM dblink_disconnect('t4943b5_w');
END
$b510$;

-- ---------------------------------------------------------------------------
-- B5-11 shadow noise: raced and moving are not disagreements
-- ---------------------------------------------------------------------------
SELECT pg_temp.live(false);
DELETE FROM public.public_search_dirty;
SELECT pg_temp.fixture(4, 'i4943b5four', now() - interval '1 day');
CREATE FUNCTION public.t4943b5_raced() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'public_search_readiness_incomplete' USING ERRCODE = '22023'; END
$f$;
CREATE TRIGGER t4943b5_raced BEFORE INSERT ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000401')
  EXECUTE FUNCTION public.t4943b5_raced();
INSERT INTO b5_run VALUES ('raced', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT (r->'compare'->>'raced')::int = 1 AND (r->'compare'->>'extra')::int = 0
      AND (r->'compare'->>'missed')::int = 0 AND (r->'compare'->>'mismatch')::int = 0
     FROM b5_run WHERE label = 'raced')
  AND EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = pg_temp.event(4)),
  'B5-11a a full-reconcile back-off counts as raced, not extra, and the page is queued again: '
  || (SELECT (r->'compare')::text FROM b5_run WHERE label = 'raced'));
DROP TRIGGER t4943b5_raced ON public.public_search_documents;
DROP FUNCTION public.t4943b5_raced();

SELECT pg_temp.fixture(5, 'i4943b5mova', now() - interval '1 day');
SELECT pg_temp.fixture(6, 'i4943b5movb', now() - interval '1 day');
SELECT public.issue_3197_reconcile_public_search_dirty();
DELETE FROM public.public_search_dirty;
UPDATE public.public_search_documents SET review_due_at = now() + interval '1 hour'
 WHERE entity_id = pg_temp.event(5);
-- While the full reconcile refreshes show-5, another session's write moves
-- show-6 (sorted after it). Modelled in-session with the run marker cleared,
-- exactly as a foreign write's trigger runs.
CREATE FUNCTION public.t4943b5_concurrent() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('issue_4943.in_search_reconcile', 'off', true);
  ALTER TABLE public.ticket_types DISABLE TRIGGER trg_ticket_types_updated_at;
  UPDATE public.ticket_types SET updated_at = clock_timestamp()
   WHERE event_id = '49435000-0000-4000-8000-000000000601';
  ALTER TABLE public.ticket_types ENABLE TRIGGER trg_ticket_types_updated_at;
  PERFORM set_config('issue_4943.in_search_reconcile', 'on', true);
  RETURN NEW;
END
$f$;
CREATE TRIGGER t4943b5_concurrent BEFORE UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000501')
  EXECUTE FUNCTION public.t4943b5_concurrent();
INSERT INTO b5_run VALUES ('moving', public.issue_3197_reconcile_public_search_dirty());
DROP TRIGGER t4943b5_concurrent ON public.public_search_documents;
DROP FUNCTION public.t4943b5_concurrent();
SELECT pg_temp.ok(
  (SELECT (r->'compare'->>'moving')::int = 1 AND (r->'compare'->>'missed')::int = 0
      AND (r->'compare'->>'extra')::int = 0 AND (r->'compare'->>'mismatch')::int = 0
      AND (r->'compare'->>'agree')::int >= 1
     FROM b5_run WHERE label = 'moving')
  AND EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = pg_temp.event(6) AND NOT by_run),
  'B5-11b a page moved by a write committed during the run counts as moving, not missed: '
  || (SELECT (r->'compare')::text FROM b5_run WHERE label = 'moving'));

-- ---------------------------------------------------------------------------
-- B5-12 shadow health: a page that keeps erroring pages job 85
-- ---------------------------------------------------------------------------
DELETE FROM public.public_search_dirty;
SELECT pg_temp.fixture(7, 'i4943b5seven', now() - interval '1 day');
CREATE FUNCTION public.t4943b5_poison7() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 't4943b5_poisoned_write_7' USING ERRCODE = 'P0001'; END
$f$;
CREATE TRIGGER t4943b5_poison7 BEFORE INSERT OR UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000701')
  EXECUTE FUNCTION public.t4943b5_poison7();
UPDATE public.public_search_dirty SET queued_at = now() - interval '2 minutes';
INSERT INTO b5_run VALUES ('shadow_poison1', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  (SELECT r->>'mode' = 'shadow' AND (r->>'requeued')::int >= 1 FROM b5_run WHERE label = 'shadow_poison1')
  AND EXISTS (SELECT 1 FROM public.public_search_dirty
               WHERE entity_id = pg_temp.event(7) AND queued_at = now() - interval '2 minutes'),
  'B5-12a in shadow the erroring page is queued again with its first age');
-- Seven minutes later it still fails: the age is kept, not reset.
UPDATE public.public_search_dirty SET queued_at = queued_at - interval '7 minutes';
INSERT INTO b5_run VALUES ('shadow_poison2', public.issue_3197_reconcile_public_search_dirty());
DO $b512$
DECLARE v_raised text;
BEGIN
  PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_dirty
                              WHERE entity_id = pg_temp.event(7) AND queued_at = now() - interval '9 minutes'),
    'B5-12b a second failing run keeps the first age');
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('issue_3197_public_search_diverged' IN v_raised) = 1
    AND position('/e/i4943b5seven/show-7' IN v_raised) > 0,
    'B5-12c job 85''s monitor names the page that keeps failing in shadow: ' || COALESCE(v_raised, '<no raise>'));
END
$b512$;
DROP TRIGGER t4943b5_poison7 ON public.public_search_documents;
DROP FUNCTION public.t4943b5_poison7();

-- ---------------------------------------------------------------------------
-- B5-13 sustained sales: raced pages are fresh work; poisoned pages still page
-- ---------------------------------------------------------------------------
DELETE FROM public.public_search_dirty;
SELECT pg_temp.fixture(8, 'i4943b5eight', now() - interval '1 day');
CREATE FUNCTION public.t4943b5_raced8() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'public_search_readiness_incomplete' USING ERRCODE = '22023'; END
$f$;
CREATE TRIGGER t4943b5_raced8 BEFORE INSERT ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000801')
  EXECUTE FUNCTION public.t4943b5_raced8();
CREATE FUNCTION public.t4943b5_poison7b() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 't4943b5_poisoned_write_7b' USING ERRCODE = 'P0001'; END
$f$;
CREATE TRIGGER t4943b5_poison7b BEFORE INSERT OR UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000701')
  EXECUTE FUNCTION public.t4943b5_poison7b();
INSERT INTO public.public_search_dirty(kind, entity_id) VALUES ('event', pg_temp.event(7));
UPDATE public.public_search_dirty SET queued_at = now() - interval '9 minutes';
INSERT INTO b5_run VALUES ('sustained1', public.issue_3197_reconcile_public_search_dirty());
DO $b513a$
DECLARE v_raised text;
BEGIN
  PERFORM pg_temp.ok(
    EXISTS (SELECT 1 FROM public.public_search_dirty
             WHERE entity_id = pg_temp.event(8) AND queued_at = now() AND raced_streak = 1)
    AND EXISTS (SELECT 1 FROM public.public_search_dirty
                 WHERE entity_id = pg_temp.event(7) AND queued_at = now() - interval '9 minutes'),
    'B5-13a the raced page is queued as fresh work (streak 1); the erroring page keeps its first age');
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('/e/i4943b5seven/show-7' IN v_raised) > 0
    AND position('/e/i4943b5eight/show-8' IN COALESCE(v_raised, '')) = 0,
    'B5-13b job 85 names the poisoned page and not the selling one: ' || COALESCE(v_raised, '<no raise>'));
END
$b513a$;
DROP TRIGGER t4943b5_poison7b ON public.public_search_documents;
DROP FUNCTION public.t4943b5_poison7b();
DELETE FROM public.public_search_dirty WHERE entity_id = pg_temp.event(7);
SELECT pg_temp.ok((public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes')->>'converged')::boolean,
  'B5-13c with only the selling page queued, job 85 stays green');
UPDATE public.public_search_dirty SET raced_streak = 14 WHERE entity_id = pg_temp.event(8);
INSERT INTO b5_run VALUES ('sustained2', public.issue_3197_reconcile_public_search_dirty());
DO $b513d$
DECLARE v_raised text;
BEGIN
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('issue_3197_public_search_diverged' IN v_raised) = 1
    AND position('/e/i4943b5eight/show-8' IN v_raised) > 0,
    'B5-13d fifteen raced runs in a row do page: ' || COALESCE(v_raised, '<no raise>'));
END
$b513d$;
DROP TRIGGER t4943b5_raced8 ON public.public_search_documents;
DROP FUNCTION public.t4943b5_raced8();
INSERT INTO b5_run VALUES ('sustained3', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = pg_temp.event(8))
  AND EXISTS (SELECT 1 FROM public.public_search_documents WHERE canonical_path = '/e/i4943b5eight/show-8')
  AND (public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes')->>'converged')::boolean,
  'B5-13e the first run it converges takes it off the queue and job 85 is green');

-- ---------------------------------------------------------------------------
-- B5-14 an indexed page whose every write fails, shadow then live
-- ---------------------------------------------------------------------------
SELECT pg_temp.live(false);
DELETE FROM public.public_search_dirty;
SELECT pg_temp.fixture(9, 'i4943b5nine', now() - interval '1 day');
SELECT public.issue_3197_reconcile_public_search_dirty();
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.public_search_documents WHERE canonical_path = '/e/i4943b5nine/show-9'),
  'B5-14a the page is indexed before the failure starts');
DELETE FROM public.public_search_dirty;
-- An edit moves the token; every write of this page's document now fails, as
-- a real failure would (the table write raises inside the reconcile).
UPDATE public.events SET title = 'Issue 4943 B5 Show 9, edited' WHERE id = pg_temp.event(9);
CREATE FUNCTION public.t4943b5_poison9() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 't4943b5_poisoned_write_9' USING ERRCODE = 'P0001'; END
$f$;
CREATE TRIGGER t4943b5_poison9 BEFORE INSERT OR UPDATE ON public.public_search_documents
  FOR EACH ROW WHEN (NEW.entity_id = '49435000-0000-4000-8000-000000000901')
  EXECUTE FUNCTION public.t4943b5_poison9();
CREATE TRIGGER t4943b5_poison9_del BEFORE DELETE ON public.public_search_documents
  FOR EACH ROW WHEN (OLD.entity_id = '49435000-0000-4000-8000-000000000901')
  EXECUTE FUNCTION public.t4943b5_poison9();
UPDATE public.public_search_dirty SET queued_at = now() - interval '2 minutes' WHERE entity_id = pg_temp.event(9);
INSERT INTO b5_run VALUES ('fail9_shadow1', public.issue_3197_reconcile_public_search_dirty());
UPDATE public.public_search_dirty SET queued_at = queued_at - interval '7 minutes' WHERE entity_id = pg_temp.event(9);
INSERT INTO b5_run VALUES ('fail9_shadow2', public.issue_3197_reconcile_public_search_dirty());
DO $b514s$
DECLARE v_raised text;
BEGIN
  PERFORM pg_temp.ok(
    (SELECT r->>'mode' = 'shadow' AND jsonb_array_length(r->'full'->'errors') >= 1 FROM b5_run WHERE label = 'fail9_shadow2')
    AND (SELECT count(*) FROM public.public_search_dirty WHERE entity_id = pg_temp.event(9)) = 1
    AND EXISTS (SELECT 1 FROM public.public_search_dirty
                 WHERE entity_id = pg_temp.event(9) AND queued_at = now() - interval '9 minutes' AND raced_streak = 0),
    'B5-14b shadow: after two failing runs the page is still queued once, with its first age');
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('issue_3197_public_search_diverged' IN v_raised) = 1
    AND position('/e/i4943b5nine/show-9' IN v_raised) > 0,
    'B5-14c shadow: job 85 names the failing page: ' || COALESCE(v_raised, '<no raise>'));
END
$b514s$;
SELECT pg_temp.live(true);
INSERT INTO b5_run VALUES ('fail9_live1', public.issue_3197_reconcile_public_search_dirty());
INSERT INTO b5_run VALUES ('fail9_live2', public.issue_3197_reconcile_public_search_dirty());
DO $b514l$
DECLARE v_raised text;
BEGIN
  PERFORM pg_temp.ok(
    (SELECT r->>'mode' = 'live' AND jsonb_array_length(r->'scoped'->'errors') >= 1 FROM b5_run WHERE label = 'fail9_live2')
    AND (SELECT count(*) FROM public.public_search_dirty WHERE entity_id = pg_temp.event(9)) = 1
    AND EXISTS (SELECT 1 FROM public.public_search_dirty
                 WHERE entity_id = pg_temp.event(9) AND queued_at = now() - interval '9 minutes'),
    'B5-14d live: two more failing runs keep it queued once, with the same first age');
  BEGIN
    PERFORM public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes');
  EXCEPTION WHEN OTHERS THEN v_raised := SQLERRM;
  END;
  PERFORM pg_temp.ok(position('/e/i4943b5nine/show-9' IN v_raised) > 0,
    'B5-14e live: job 85 names the failing page: ' || COALESCE(v_raised, '<no raise>'));
END
$b514l$;
DROP TRIGGER t4943b5_poison9 ON public.public_search_documents;
DROP TRIGGER t4943b5_poison9_del ON public.public_search_documents;
DROP FUNCTION public.t4943b5_poison9();
INSERT INTO b5_run VALUES ('fail9_recover', public.issue_3197_reconcile_public_search_dirty());
SELECT pg_temp.ok(
  NOT EXISTS (SELECT 1 FROM public.public_search_dirty WHERE entity_id = pg_temp.event(9))
  AND (pg_temp.anon('/e/i4943b5nine/show-9'))->>'state' = 'search_ready'
  AND (public.issue_3197_assert_public_search_converged(interval '0', interval '5 minutes')->>'converged')::boolean,
  'B5-14f once writes work, one run re-indexes the page and job 85 clears');

SELECT 'ISSUE-4943 B5 public search dirty suite PASS' AS result;

ROLLBACK;
