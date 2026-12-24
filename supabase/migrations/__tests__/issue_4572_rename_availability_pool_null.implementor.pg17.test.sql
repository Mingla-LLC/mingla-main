-- MINGLA-INVARIANT: I-4572-WIZARD-NULL-POOL-RENAME | issue #4572 | A pending venue built by the Host wizard's own writers (availability and reservation settings written before the place record exists, so their place_pool_id is NULL) can have its name and slug corrected and rolled back; a set place_pool_id that names another place is still refused.
-- #4572 follow-up — executable PostgreSQL 17 proof of 20290315214572.
-- BEGIN ... ROLLBACK: every fixture rolls back.
--
-- The fixture is made by the Host wizard's real database writers, in the
-- wizard's order: biz_create_venue_listing (no place record yet, so it writes
-- availability with place_pool_id NULL), issue_4490_set_venue_feature for
-- table reservations (settings, also NULL), then the place record is attached
-- to the venue and its pipeline (what the tier-1 authoring step does), then
-- the price range.
--
-- N0  fixture shape: availability and settings place_pool_id NULL, pipeline
--     pool = venue pool, seven hours of the venue's brand.
-- N1  preview eligible; name/slug correction ok; settings, availability and
--     table reservations untouched; rollback ok.
-- N2  availability or settings naming another place -> DEPENDENCY_NOT_EMPTY.
--
-- FAILS-ON-REVERT: with 20290315204572's bodies (availability must name the
-- venue's pool, settings must match it) N1 returns DEPENDENCY_NOT_EMPTY.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users(id,email) VALUES ('45721000-0000-4000-8000-000000000001','owner-4572b@example.test');
INSERT INTO public.creator_accounts(id) VALUES ('45721000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,pricing_currency)
VALUES ('45721000-0000-4000-8000-000000000003','45721000-0000-4000-8000-000000000001','Issue 4572 wizard','issue-4572-wizard','USD','USD');
UPDATE public.brand_team_members SET role='brand_owner',accepted_at=now(),removed_at=NULL
WHERE brand_id='45721000-0000-4000-8000-000000000003' AND user_id='45721000-0000-4000-8000-000000000001';
INSERT INTO public.place_pool(id,name,lat,lng,types,primary_type,is_active,is_claimed,is_servable,fetched_via,business_author_brand_id,
  business_authoring_status,business_authoring_inputs)
VALUES('45721000-0000-4000-8000-000000000010','Harmattan Rename Proof',6.45,3.40,ARRAY['night_club','point_of_interest'],'night_club',true,true,false,
  'business_authored','45721000-0000-4000-8000-000000000003','processing','{"tier1":{"name":"Harmattan Rename Proof","venueCategory":"club"}}');
CREATE TEMP TABLE t4572n_mark(k text PRIMARY KEY, v jsonb);
GRANT SELECT, INSERT, UPDATE ON t4572n_mark TO authenticated;

-- The wizard's create and its Features step, as the brand owner.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45721000-0000-4000-8000-000000000001',true);
DO $create$
DECLARE v_id uuid;
BEGIN
  v_id := public.biz_create_venue_listing(
    '45721000-0000-4000-8000-000000000003','Harmattan Rename Proof','harmattanrenameproof','A test venue',
    '',6.45,3.40,'Lagos','NG','1 Proof Road','club','','',
    'https://images.example.test/stock-cover.jpg','image',
    (SELECT jsonb_agg(jsonb_build_object('weekday',d,'open_time','18:00','close_time','23:00','is_closed',false) ORDER BY d)
       FROM generate_series(0,6) d),
    NULL,'exact','','','','',NULL);
  INSERT INTO t4572n_mark VALUES('venue', to_jsonb(v_id::text));
  PERFORM public.issue_4490_set_venue_feature(v_id,'table_reservations',true,NULL,NULL,NULL,'4572n-tables');
END
$create$;
RESET ROLE;
-- The tier-1 authoring step attaches the place record to the venue and its pipeline.
UPDATE public.venue_listings SET place_pool_id='45721000-0000-4000-8000-000000000010'
WHERE id=((SELECT v FROM t4572n_mark WHERE k='venue')#>>'{}')::uuid;
UPDATE public.brand_place_pipeline_state SET place_pool_id='45721000-0000-4000-8000-000000000010', status='processing'
WHERE venue_id=((SELECT v FROM t4572n_mark WHERE k='venue')#>>'{}')::uuid;
INSERT INTO public.place_discovery_price_ranges(place_pool_id,brand_id,venue_id,status,source_min_minor,source_currency_code,source_type)
VALUES('45721000-0000-4000-8000-000000000010','45721000-0000-4000-8000-000000000003',((SELECT v FROM t4572n_mark WHERE k='venue')#>>'{}')::uuid,
  'active',500000,'USD','business_authored');

CREATE FUNCTION pg_temp.t4572n_venue() RETURNS uuid LANGUAGE sql AS $f$
  SELECT ((SELECT v FROM t4572n_mark WHERE k='venue')#>>'{}')::uuid;
$f$;
CREATE FUNCTION pg_temp.t4572n_rows() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'settings',(SELECT jsonb_build_object('ctid',ctid::text,'row',to_jsonb(s)) FROM public.venue_reservation_settings s WHERE venue_id=pg_temp.t4572n_venue()),
    'availability',(SELECT jsonb_build_object('ctid',ctid::text,'row',to_jsonb(a)) FROM public.venue_availability_config a WHERE venue_id=pg_temp.t4572n_venue()),
    'tables',(SELECT to_jsonb(f) FROM public.venue_features f WHERE venue_id=pg_temp.t4572n_venue() AND feature_key='table_reservations'));
$f$;

-- ── N0 the fixture is what the wizard writes ─────────────────────────────────
DO $n0$
DECLARE v_id uuid := pg_temp.t4572n_venue();
BEGIN
  IF (SELECT place_pool_id FROM public.venue_availability_config WHERE venue_id=v_id) IS NOT NULL
     OR (SELECT count(*) FROM public.venue_availability_config WHERE venue_id=v_id) <> 1 THEN
    RAISE EXCEPTION '#4572 N0a the wizard availability row is expected with place_pool_id NULL';
  END IF;
  IF (SELECT count(*) FROM public.venue_reservation_settings WHERE venue_id=v_id AND place_pool_id IS NULL AND reservations_enabled) <> 1 THEN
    RAISE EXCEPTION '#4572 N0b the wizard settings row is expected switched on with place_pool_id NULL';
  END IF;
  IF (SELECT count(*) FROM public.brand_hours h JOIN public.venue_listings l ON l.id=h.venue_id WHERE h.venue_id=v_id AND h.brand_id=l.brand_id) <> 7
     OR (SELECT count(*) FROM public.brand_place_pipeline_state s JOIN public.venue_listings l ON l.id=s.venue_id
         WHERE s.venue_id=v_id AND s.place_pool_id=l.place_pool_id AND s.brand_id=l.brand_id) <> 1 THEN
    RAISE EXCEPTION '#4572 N0c hours or pipeline do not match the wizard shape';
  END IF;
END
$n0$;
INSERT INTO t4572n_mark VALUES('rows', pg_temp.t4572n_rows());

-- ── N1 the wizard venue is renamed and rolled back ───────────────────────────
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45721000-0000-4000-8000-000000000001',true);
DO $n1$
DECLARE p jsonb; r jsonb; v_id uuid := pg_temp.t4572n_venue();
BEGIN
  p := public.preview_pending_venue_identity_correction(v_id);
  IF p->>'eligible' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION '#4572 N1a a wizard venue with NULL-pool availability must be eligible: %', p;
  END IF;
  r := public.correct_pending_venue_identity(
    v_id,(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Renamed','harmattanrenamed',p#>>'{current,category}','Rename the proof venue',
    '45721000-0000-4000-8000-000000000101',p->>'schema_fingerprint',p->>'state_fingerprint');
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '#4572 N1b rename failed: %', r; END IF;
  INSERT INTO t4572n_mark VALUES('audit', to_jsonb(r->>'audit_id'));
END
$n1$;
RESET ROLE;
DO $n1check$
BEGIN
  IF (SELECT name||'|'||slug FROM public.venue_listings WHERE id=pg_temp.t4572n_venue()) <> 'Harmattan Renamed|harmattanrenamed' THEN
    RAISE EXCEPTION '#4572 N1c the venue was not renamed';
  END IF;
  IF pg_temp.t4572n_rows() IS DISTINCT FROM (SELECT v FROM t4572n_mark WHERE k='rows') THEN
    RAISE EXCEPTION '#4572 N1d the rename rewrote settings, availability or table reservations';
  END IF;
END
$n1check$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45721000-0000-4000-8000-000000000001',true);
DO $n1rollback$
DECLARE p jsonb; r jsonb; v_id uuid := pg_temp.t4572n_venue();
BEGIN
  p := public.preview_pending_venue_identity_correction(v_id);
  r := public.correct_pending_venue_identity(
    v_id,(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Rename Proof','harmattanrenameproof',p#>>'{current,category}','Undo the proof rename',
    '45721000-0000-4000-8000-000000000102',p->>'schema_fingerprint',p->>'state_fingerprint','rollback',
    ((SELECT v FROM t4572n_mark WHERE k='audit')#>>'{}')::uuid);
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '#4572 N1e rollback failed: %', r; END IF;
END
$n1rollback$;
RESET ROLE;
DO $n1after$
BEGIN
  IF (SELECT name||'|'||slug FROM public.venue_listings WHERE id=pg_temp.t4572n_venue()) <> 'Harmattan Rename Proof|harmattanrenameproof'
     OR pg_temp.t4572n_rows() IS DISTINCT FROM (SELECT v FROM t4572n_mark WHERE k='rows') THEN
    RAISE EXCEPTION '#4572 N1f rollback did not restore the name or touched settings and availability';
  END IF;
END
$n1after$;

-- ── N2 a set place_pool_id naming another place is still refused ─────────────
CREATE FUNCTION pg_temp.t4572n_code() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p jsonb;
BEGIN
  PERFORM set_config('role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub','45721000-0000-4000-8000-000000000001',true);
  p := public.preview_pending_venue_identity_correction(pg_temp.t4572n_venue());
  PERFORM set_config('role','postgres',true);
  RETURN COALESCE(p->>'code','ok');
END
$f$;
INSERT INTO public.place_pool(id,name,lat,lng,types,primary_type,is_active,is_claimed,is_servable,fetched_via)
VALUES('45721000-0000-4000-8000-000000000011','Another place',6.46,3.41,ARRAY['bar'],'bar',true,false,false,'business_authored');
DO $n2$
DECLARE v_code text;
BEGIN
  IF pg_temp.t4572n_code() <> 'ok' THEN RAISE EXCEPTION '#4572 N2 baseline must be eligible'; END IF;
  BEGIN
    UPDATE public.venue_availability_config SET place_pool_id='45721000-0000-4000-8000-000000000011' WHERE venue_id=pg_temp.t4572n_venue();
    v_code := pg_temp.t4572n_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 N2a availability naming another place: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;
  BEGIN
    UPDATE public.venue_reservation_settings SET place_pool_id='45721000-0000-4000-8000-000000000011' WHERE venue_id=pg_temp.t4572n_venue();
    v_code := pg_temp.t4572n_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 N2b settings naming another place: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;
  IF pg_temp.t4572n_code() <> 'ok' THEN RAISE EXCEPTION '#4572 N2 every refusal must undo cleanly'; END IF;
END
$n2$;

ROLLBACK;
