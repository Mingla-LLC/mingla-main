-- #4943 step B slice B5 (20290311034943): independent tester adversarial proof.
--
-- Every edit kind is replayed three times from the same promoted baseline, each
-- time inside its own subtransaction that is rolled back afterwards:
--   (a) ORIGIN  the unchanged full reconcile alone (what job 84 ran before B5);
--   (b) SHADOW  the minute job with the switch off;
--   (c) LIVE    the minute job with the switch on (JSON true), then a full
--               reconcile, which must find nothing left to change.
--   TA-1  shadow writes exactly what origin writes: identical search documents
--         (every column) and identical IndexNow outbox rows, for every edit.
--   TA-2  shadow compare counts no missed, extra or mismatch for every edit.
--   TA-3  live decides exactly what origin decides, page by page, and leaves
--         nothing for the full reconcile (nightly sweep) to correct. (Serial
--         only: the concurrent lost-update race is reported on #4943.)
--   TA-4  the switch is JSON true only: the string "true", 1 and a missing key
--         stay in shadow (the full reconcile still writes).
--   TA-5  the queue is drained in shadow and deduplicated: 50 sales of one
--         ticket tier leave one pending row; account writes that leave
--         deleted_at alone queue nothing.
--   TA-6  job 85 on day one (fresh state, shadow) does not page; the registry
--         has no drift for the minute job or the sweep.
--
-- Edits covered: event title, unpublish (unlisted), cancel, soft delete, ticket tier delete,
-- date passing (clock only), sale window closing and opening (clock only),
-- review_due_at inside the 24 h refresh window (clock only), ticket sale, brand
-- rename, brand soft delete (slugs are immutable, I-17), creator soft delete, venue verification, place
-- summary edit, operator delete of an auto page, heir taking over a path.
-- Clock-only edits are written with session_replication_role = replica so no
-- trigger fires: they model time passing, not a write.
--
-- One transaction + ROLLBACK. Fixture ids 49437000-, emails example.test.

\set ON_ERROR_STOP on
BEGIN;

SELECT pg_advisory_xact_lock(hashtext('issue_3197_public_search_reconcile'));
DELETE FROM public.public_search_dirty;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943B5-TA FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

CREATE FUNCTION pg_temp.live(p_value jsonb) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_value IS NULL THEN
    DELETE FROM public.admin_config WHERE key = 'issue_4943_public_search_dirty_live';
  ELSE
    INSERT INTO public.admin_config(key, value) VALUES ('issue_4943_public_search_dirty_live', p_value)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  END IF;
END
$f$;

CREATE FUNCTION pg_temp.id(p_n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT ('49437000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;

CREATE FUNCTION pg_temp.docs() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_object_agg(d.canonical_path, to_jsonb(d) - 'id' - 'created_at' - 'updated_at'), '{}'::jsonb)
    FROM public.public_search_documents d WHERE d.canonical_path LIKE '%i4943b5ta%';
$f$;
CREATE FUNCTION pg_temp.outbox() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(jsonb_build_array(o.canonical_url, o.operation, o.entity_kind, o.source_updated_at)
           ORDER BY o.canonical_url, o.operation, o.source_updated_at), '[]'::jsonb)
    FROM public.search_indexnow_outbox o WHERE o.canonical_url LIKE '%i4943b5ta%';
$f$;
CREATE FUNCTION pg_temp.mine(p jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(p) e(k, v) WHERE k LIKE '%i4943b5ta%';
$f$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at) VALUES
  (pg_temp.id(1),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','b5-ta-i4943@example.test','x',now(),now()),
  (pg_temp.id(2),'00000000-0000-0000-0000-000000000000','authenticated','authenticated','b5-ta2-i4943@example.test','x',now(),now());
INSERT INTO public.creator_accounts(id) VALUES (pg_temp.id(1)), (pg_temp.id(2));

CREATE FUNCTION pg_temp.brand(p_id uuid, p_account uuid, p_slug text, p_kind text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.brands(id,account_id,name,slug,description,kind,cover_media_url,cover_media_type,
    claim_status,default_currency,pricing_currency,created_at,updated_at)
  VALUES (p_id,p_account,'Issue 4943 B5 TA '||p_slug,p_slug,
    'A real public host description with enough useful detail for explorers to understand this organizer.',
    p_kind,'https://images.example.test/'||p_slug||'.jpg','image','none','USD','usd',
    now()-interval '2 hour',now()-interval '2 hour');
$f$;
CREATE FUNCTION pg_temp.event(p_id uuid, p_brand uuid, p_slug text, p_sale_start timestamptz) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.events(id,brand_id,created_by,title,description,slug,event_type,visibility,status,timezone,
    location_text,is_online,city,cover_media_url,cover_media_type,theme,published_at,updated_at)
  VALUES (p_id,p_brand,pg_temp.id(1),'Issue 4943 B5 TA '||p_slug,
    'A ticketed show with enough detail to pass every #2986 content rule.',p_slug,'event','public','scheduled','UTC',
    'Downtown Durham',false,'Durham','https://images.example.test/'||p_slug||'.jpg','image','{}',now(),now()-interval '2 hour');
  INSERT INTO public.event_dates(event_id,start_at,end_at,is_master,timezone,updated_at)
  VALUES (p_id,now()+interval '7 day',now()+interval '7 day 3 hour',true,'UTC',now()-interval '2 hour');
  INSERT INTO public.ticket_types(event_id,name,price_cents,currency,quantity_total,is_free,available_online,
    sale_start_at,updated_at)
  VALUES (p_id,'General admission',2500,'USD',100,false,true,p_sale_start,now()-interval '2 hour');
$f$;

-- Brand A: two events (a1, a2) and an event whose sale opens tomorrow (a3).
SELECT pg_temp.brand(pg_temp.id(100), pg_temp.id(1), 'i4943b5taa', 'popup');
SELECT pg_temp.event(pg_temp.id(101), pg_temp.id(100), 'a-one', now()-interval '1 day');
SELECT pg_temp.event(pg_temp.id(102), pg_temp.id(100), 'a-two', now()-interval '1 day');
SELECT pg_temp.event(pg_temp.id(103), pg_temp.id(100), 'a-three', now()+interval '1 day');
-- Brand B (second account): its only event b1, so the brand page lives or dies with it.
SELECT pg_temp.brand(pg_temp.id(200), pg_temp.id(2), 'i4943b5tab', 'popup');
SELECT pg_temp.event(pg_temp.id(201), pg_temp.id(200), 'b-one', now()-interval '1 day');
-- Brand V: a verified venue on a place, and a venue awaiting verification.
SELECT pg_temp.brand(pg_temp.id(300), pg_temp.id(1), 'i4943b5tav', 'physical');
INSERT INTO public.place_pool(id,name,lat,lng,generative_summary,updated_at)
VALUES (pg_temp.id(310),'Issue 4943 B5 TA place',35.99,-78.9,
        'A riverside hall with long tables, a small stage and a kitchen that cooks for big groups.',
        now()-interval '2 hour');
INSERT INTO public.venue_listings(id,brand_id,slug,name,lat,lng,venue_category,city,country_code,
  cover_media_url,cover_media_type,claim_status,place_pool_id,updated_at)
VALUES (pg_temp.id(301),pg_temp.id(300),'hall','Issue 4943 B5 TA hall',35.99,-78.9,'restaurant','Durham','US',
        'https://images.example.test/hall.jpg','image','verified',pg_temp.id(310),now()-interval '2 hour'),
       (pg_temp.id(302),pg_temp.id(300),'loft','Issue 4943 B5 TA loft',35.98,-78.9,'restaurant','Durham','US',
        'https://images.example.test/loft.jpg','image','pending_review',NULL,now()-interval '2 hour');

-- Baseline: the full reconcile promotes what qualifies; queue empty; the
-- minute job's watermark one minute back (the clock edits land inside it).
SELECT public.issue_3197_reconcile_public_search();
DELETE FROM public.public_search_dirty;
UPDATE public.public_search_dirty_state SET watermark = now() - interval '1 minute' WHERE id;
SELECT pg_temp.ok(
  (SELECT count(*) FROM public.public_search_documents WHERE canonical_path LIKE '%i4943b5ta%'
     AND lifecycle_state = 'search_ready') = 6
  AND NOT EXISTS (SELECT 1 FROM public.public_search_documents WHERE canonical_path = '/e/i4943b5taa/a-three'),
  'TA-0 baseline: brands A and B, events a1 a2 b1, verified venue hall are search ready; a3 (sale not open) is not');

-- ── The edit matrix ─────────────────────────────────────────────────────────
CREATE TEMP TABLE ta_edit(ord int, label text, sql text, clock boolean, expect_change boolean);
INSERT INTO ta_edit VALUES
 (1,'event title edit',$$UPDATE public.events SET title='Issue 4943 B5 TA a-one renamed' WHERE id=pg_temp.id(101)$$,false,true),
 (2,'event unpublished (unlisted)',$$UPDATE public.events SET visibility='hidden' WHERE id=pg_temp.id(101)$$,false,true),
 (3,'event cancelled',$$UPDATE public.events SET status='cancelled' WHERE id=pg_temp.id(201)$$,false,true),
 (4,'event soft deleted',$$UPDATE public.events SET deleted_at=now() WHERE id=pg_temp.id(201)$$,false,true),
 (5,'only ticket tier hard deleted',$$DELETE FROM public.ticket_types WHERE event_id=pg_temp.id(102)$$,false,true),
 (6,'master date passed (clock)',$$UPDATE public.event_dates SET start_at=now()-interval '3 hour', end_at=now()-interval '30 second' WHERE event_id=pg_temp.id(201) AND is_master$$,true,true),
 (7,'sale window closed (clock)',$$UPDATE public.ticket_types SET sale_end_at=now()-interval '30 second' WHERE event_id=pg_temp.id(201)$$,true,true),
 (8,'sale window opened (clock)',$$UPDATE public.ticket_types SET sale_start_at=now()-interval '30 second' WHERE event_id=pg_temp.id(103)$$,true,true),
 (9,'review due inside the 24 h refresh window (clock)',$$UPDATE public.public_search_documents SET review_due_at=now()+interval '23 hour' WHERE canonical_path IN ('/b/i4943b5taa','/b/i4943b5tav/v/hall')$$,true,true),
 (10,'ticket sale (sold_count, updated_at)',$$UPDATE public.ticket_types SET sold_count=sold_count+1 WHERE event_id=pg_temp.id(101)$$,false,true),
 (11,'brand rename',$$UPDATE public.brands SET name='Issue 4943 B5 TA renamed' WHERE id=pg_temp.id(100)$$,false,true),
 (12,'venue brand soft deleted',$$UPDATE public.brands SET deleted_at=now() WHERE id=pg_temp.id(300)$$,false,true),
 (13,'creator account soft deleted',$$UPDATE public.creator_accounts SET deleted_at=now() WHERE id=pg_temp.id(2)$$,false,true),
 (14,'venue verified',$$UPDATE public.venue_listings SET claim_status='verified' WHERE id=pg_temp.id(302)$$,false,true),
 (15,'venue verification revoked',$$UPDATE public.venue_listings SET claim_status='revoked' WHERE id=pg_temp.id(301)$$,false,true),
 (16,'place summary edited',$$UPDATE public.place_pool SET generative_summary='A riverside hall rebuilt with a roof terrace, a stage and a kitchen for big groups.' WHERE id=pg_temp.id(310)$$,false,true),
 (17,'operator deletes an auto page',$$DELETE FROM public.public_search_documents WHERE canonical_path='/e/i4943b5taa/a-two'$$,false,true),
 (18,'heir takes over a path',$$UPDATE public.events SET deleted_at=now() WHERE id=pg_temp.id(102); SELECT pg_temp.event(pg_temp.id(104), pg_temp.id(100), 'a-two', now()-interval '1 day')$$,false,true),
 (19,'unrelated account column',$$UPDATE public.creator_accounts SET updated_at=now() WHERE id=pg_temp.id(1)$$,false,false);

CREATE TEMP TABLE ta_result(ord int, label text, origin_docs jsonb, origin_box jsonb, origin_changes jsonb,
  shadow_docs jsonb, shadow_box jsonb, shadow_cmp jsonb, live_changes jsonb, live_after_full jsonb, live_queue int);

DO $matrix$
DECLARE
  e record;
  v_before jsonb;
  v_r jsonb;
  o_docs jsonb; o_box jsonb; o_ch jsonb;
  s_docs jsonb; s_box jsonb; s_cmp jsonb;
  l_ch jsonb; l_after jsonb; l_q int;
BEGIN
  FOR e IN SELECT * FROM ta_edit ORDER BY ord LOOP
    -- (a) origin
    BEGIN
      IF e.clock THEN SET LOCAL session_replication_role = replica; END IF;
      EXECUTE e.sql;
      SET LOCAL session_replication_role = origin;
      v_before := public.issue_4943_public_search_snapshot();
      PERFORM public.issue_3197_reconcile_public_search();
      o_ch := pg_temp.mine(public.issue_4943_public_search_changes(v_before, public.issue_4943_public_search_snapshot()));
      o_docs := pg_temp.docs(); o_box := pg_temp.outbox();
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ta_rollback';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ta_rollback' THEN RAISE; END IF;
    END;
    -- (b) shadow
    BEGIN
      PERFORM pg_temp.live('false'::jsonb);
      IF e.clock THEN SET LOCAL session_replication_role = replica; END IF;
      EXECUTE e.sql;
      SET LOCAL session_replication_role = origin;
      v_r := public.issue_3197_reconcile_public_search_dirty();
      s_cmp := v_r->'compare';
      s_docs := pg_temp.docs(); s_box := pg_temp.outbox();
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ta_rollback';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ta_rollback' THEN RAISE; END IF;
    END;
    -- (c) live, then the full reconcile
    BEGIN
      PERFORM pg_temp.live('true'::jsonb);
      IF e.clock THEN SET LOCAL session_replication_role = replica; END IF;
      EXECUTE e.sql;
      SET LOCAL session_replication_role = origin;
      v_before := public.issue_4943_public_search_snapshot();
      v_r := public.issue_3197_reconcile_public_search_dirty();
      l_ch := pg_temp.mine(public.issue_4943_public_search_changes(v_before, public.issue_4943_public_search_snapshot()));
      SELECT count(*) INTO l_q FROM public.public_search_dirty;
      v_before := public.issue_4943_public_search_snapshot();
      PERFORM public.issue_3197_reconcile_public_search();
      l_after := pg_temp.mine(public.issue_4943_public_search_changes(v_before, public.issue_4943_public_search_snapshot()));
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ta_rollback';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ta_rollback' THEN RAISE; END IF;
    END;
    INSERT INTO ta_result VALUES (e.ord, e.label, o_docs, o_box, o_ch, s_docs, s_box, s_cmp, l_ch, l_after, l_q);
  END LOOP;
END
$matrix$;

-- Each edit really changes (or, for the control, does not change) a page.
SELECT pg_temp.ok((o.origin_changes <> '{}'::jsonb) = t.expect_change, 'TA-0 '||t.label||': origin '||o.origin_changes::text)
  FROM ta_result o JOIN ta_edit t USING (ord) ORDER BY ord;
-- TA-1 shadow = origin, documents and IndexNow outbox.
SELECT pg_temp.ok(o.shadow_docs = o.origin_docs AND o.shadow_box = o.origin_box,
                  'TA-1 '||o.label||': shadow writes exactly what origin writes (documents + IndexNow)')
  FROM ta_result o ORDER BY ord;
-- TA-2 shadow compare counts no disagreement.
SELECT pg_temp.ok((o.shadow_cmp->>'missed')::int = 0 AND (o.shadow_cmp->>'extra')::int = 0
                  AND (o.shadow_cmp->>'mismatch')::int = 0,
                  'TA-2 '||o.label||': shadow compare '||(o.shadow_cmp - 'samples')::text)
  FROM ta_result o ORDER BY ord;
-- TA-3 live = origin decisions, nothing left for the sweep, queue drained.
-- (A removal deletes the document, and the document delete trigger queues its
-- entity again once; the next minute re-decides it as a no-op.)
SELECT pg_temp.ok(o.live_changes = o.origin_changes AND o.live_after_full = '{}'::jsonb
                  AND o.live_queue <= (SELECT count(*) FROM jsonb_each_text(o.live_changes) c WHERE c.value = 'remove'),
                  'TA-3 '||o.label||': live '||o.live_changes::text||' after-full '||o.live_after_full::text
                  ||' queue '||o.live_queue)
  FROM ta_result o ORDER BY ord;

-- ── TA-4 only JSON true is live ─────────────────────────────────────────────
DO $ta4$
DECLARE v_val jsonb; v_r jsonb;
BEGIN
  FOREACH v_val IN ARRAY ARRAY['"true"'::jsonb, '1'::jsonb, '{"on":true}'::jsonb, NULL] LOOP
    BEGIN
      PERFORM pg_temp.live(v_val);
      UPDATE public.events SET title = 'Issue 4943 B5 TA four' WHERE id = pg_temp.id(101);
      v_r := public.issue_3197_reconcile_public_search_dirty();
      PERFORM pg_temp.ok(v_r->>'mode' = 'shadow' AND v_r->'full' IS NOT NULL
                         AND (v_r->'full'->>'refreshed')::int >= 1,
                         'TA-4 switch value '||COALESCE(v_val::text, '(missing)')||' stays in shadow and the full reconcile writes');
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ta_rollback';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ta_rollback' THEN RAISE; END IF;
    END;
  END LOOP;
END
$ta4$;

-- ── TA-5 queue dedupe and drain in shadow ───────────────────────────────────
SELECT pg_temp.live('false'::jsonb);
DELETE FROM public.public_search_dirty;
DO $ta5$
BEGIN
  FOR i IN 1..50 LOOP
    UPDATE public.ticket_types SET held_count = held_count + 1 WHERE event_id = pg_temp.id(101);
  END LOOP;
END
$ta5$;
SELECT pg_temp.ok((SELECT count(*) FROM public.public_search_dirty) = 1,
  'TA-5a 50 sales of one tier leave one pending queue row');
CREATE TEMP TABLE ta5 AS SELECT public.issue_3197_reconcile_public_search_dirty() AS r;
SELECT pg_temp.ok((SELECT (r->>'queued')::int FROM ta5) = 1
                  AND NOT EXISTS (SELECT 1 FROM public.public_search_dirty),
  'TA-5b a shadow run drains the queue: '||(SELECT (r - 'full')::text FROM ta5)
  ||' left '||(SELECT count(*) FROM public.public_search_dirty));
UPDATE public.creator_accounts SET updated_at = now() WHERE id = pg_temp.id(1);
UPDATE public.creator_accounts SET deleted_at = NULL WHERE id = pg_temp.id(1);
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.public_search_dirty),
  'TA-5c account writes that leave deleted_at unchanged queue nothing');

-- ── TA-6 job 85 on day one; registry ────────────────────────────────────────
UPDATE public.public_search_dirty_state
   SET last_dirty_run_at = NULL, last_full_sweep_at = NULL, created_at = now() WHERE id;
SELECT pg_temp.ok((public.issue_3197_assert_public_search_converged()->>'converged')::boolean,
  'TA-6a the monitor does not page on a fresh state in shadow (no run yet, no sweep yet)');
SELECT pg_temp.live('false'::jsonb);
SELECT public.issue_3197_reconcile_public_search_dirty();
SELECT pg_temp.ok((SELECT last_full_sweep_at = now() FROM public.public_search_dirty_state WHERE id),
  'TA-6b in shadow every minute run counts as a successful full reconcile');
SELECT pg_temp.ok((public.issue_3197_assert_public_search_converged()->>'converged')::boolean,
  'TA-6c the monitor is green after a shadow minute run');
SELECT pg_temp.ok(
  (SELECT count(*) FROM public.ops_cron_registry r JOIN cron.job j ON j.jobname = r.jobname
    WHERE r.jobname IN ('issue_3197_public_search_reconcile', 'issue_3197_public_search_full_sweep')
      AND r.schedule = j.schedule AND r.active = j.active) = 2,
  'TA-6d registry matches cron.job for the minute job and the sweep');

ROLLBACK;
\echo ISSUE-4943 B5 tester adversarial suite PASS
