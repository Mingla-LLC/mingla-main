-- MINGLA-INVARIANT: I-4572-PENDING-VENUE-WIZARD-RENAME | issue #4572 | A wizard-made pending venue (cover, theme, features, one price range, no reservation settings) can have its name and slug corrected and rolled back with all of that untouched; a type change once features exist is CATEGORY_LOCKED; a rename never resets reservations or availability.
-- MINGLA-INVARIANT: I-4572-PENDING-VENUE-STILL-REFUSED | issue #4572 | A pending venue with a space, a foreign or second price range, a reconciled price revision, a video cover job, or a rejection, call or duplicate mark is still refused by the #2099 correction tool.
-- #4572 — executable PostgreSQL 17 proof of 20290315204572 (the #2099 pin owner
-- that lets Admin rename a new pending venue). BEGIN ... ROLLBACK: every
-- fixture rolls back.
--
-- T1  wizard venue: preview eligible + category_locked; name/slug correction ok;
--     cover/poster/theme/features/price range/revisions/availability identical;
--     pipeline reset; one audit row with settings null; rollback restores.
-- T2  type change with features -> CATEGORY_LOCKED, zero writes (the stays row
--     keeps its version); a venue with no features is not type-locked.
-- T3  reservation settings on + table_reservations feature on: a rename leaves
--     both alone (no reset, no mirror flip), and its rollback too; neither
--     rewrites the settings or availability row (row address unchanged).
-- T4  still refused: a space, a price range on this pool for no venue, a price
--     range of another brand, a price range not active or not host-authored,
--     a reconciled revision, a venue video cover job
--     -> DEPENDENCY_NOT_EMPTY; a rejection -> POOL_INELIGIBLE.
-- T5  a feature edit between preview and correct -> STALE_VERSION, no write.
--
-- FAILS-ON-REVERT: deleting the R1 rewrite (cover/theme) makes T1's preview
-- POOL_INELIGIBLE; deleting R2 makes it DEPENDENCY_NOT_EMPTY (features lane);
-- deleting R3 makes it DEPENDENCY_NOT_EMPTY (no settings row); deleting R4
-- makes T2 succeed and bump the stays row; deleting R5 makes T3's rename turn
-- reservations and the table reservations feature off; deleting R5's rollback
-- guard makes T3h fail (the rollback rewrites both rows); deleting the
-- active/host-authored price range condition makes T4h and T4i fail.
\set ON_ERROR_STOP on
BEGIN;

DO $static$
DECLARE v_def text;
BEGIN
  SELECT pg_get_functiondef('public.correct_pending_venue_identity(uuid,uuid,uuid,timestamptz,text,text,text,text,text,text,text,uuid,text,text,text,uuid)'::regprocedure) INTO v_def;
  IF strpos(v_def, '''CATEGORY_LOCKED''') = 0 OR strpos(v_def, 'cover_media_url') > 0 THEN
    RAISE EXCEPTION '#4572 static: the correction writer is not the 20290315204572 shape';
  END IF;
  IF strpos(v_def, 'bbc5f6c17f027971779cd5cfcc759982') = 0 THEN
    RAISE EXCEPTION '#4572 static: the correction writer lost the reviewed pin';
  END IF;
END
$static$;

-- Fixture: one brand owner, one other brand, one wizard-shaped pending venue.
INSERT INTO auth.users(id,email) VALUES
  ('45720000-0000-4000-8000-000000000001','owner-4572@example.test'),
  ('45720000-0000-4000-8000-000000000002','other-4572@example.test');
INSERT INTO public.creator_accounts(id) VALUES
  ('45720000-0000-4000-8000-000000000001'),('45720000-0000-4000-8000-000000000002');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,pricing_currency) VALUES
  ('45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000001','Issue 4572 brand','issue-4572-brand','USD','USD'),
  ('45720000-0000-4000-8000-000000000004','45720000-0000-4000-8000-000000000002','Issue 4572 other','issue-4572-other','USD','USD');
UPDATE public.brand_team_members SET role='brand_owner',accepted_at=now(),removed_at=NULL
WHERE brand_id='45720000-0000-4000-8000-000000000003' AND user_id='45720000-0000-4000-8000-000000000001';
INSERT INTO public.place_pool(id,name,lat,lng,types,primary_type,is_active,is_claimed,is_servable,fetched_via,business_author_brand_id,
  business_authoring_status,business_authoring_inputs)
VALUES('45720000-0000-4000-8000-000000000010','Harmatan Club',6.45,3.40,ARRAY['amusement_center'],'amusement_center',true,true,false,
  'business_authored','45720000-0000-4000-8000-000000000003','processing',
  '{"tier1":{"name":"Harmatan Club","venueCategory":"play"}}');
INSERT INTO public.place_pool(id,name,lat,lng,types,primary_type,is_active,is_claimed,is_servable,fetched_via)
VALUES('45720000-0000-4000-8000-000000000011','Neighbour pool',6.46,3.41,ARRAY['bar'],'bar',true,false,false,'business_authored');
INSERT INTO public.venue_listings(id,brand_id,place_pool_id,slug,name,address,city,country_code,lat,lng,venue_category,claim_status,
  cover_media_url,cover_media_type,cover_media_poster_url,theme_color_override)
VALUES('45720000-0000-4000-8000-000000000020','45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000010',
  'harmatanclub','Harmatan Club','1 Preserve Road','Lagos','NG',6.45,3.40,'play','pending_review',
  'https://example.test/brand_covers/45720000-0000-4000-8000-000000000003/cover.jpg','image',
  'https://example.test/brand_covers/45720000-0000-4000-8000-000000000003/poster.jpg','#112233');
INSERT INTO public.brand_hours(brand_id,venue_id,weekday,open_time,close_time,is_closed)
SELECT '45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000020',d,'09:00','17:00',false FROM generate_series(0,6) d;
INSERT INTO public.brand_place_pipeline_state(brand_id,place_pool_id,venue_id,status,last_error_message)
VALUES('45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000020','processing','');
-- The Host wizard writes availability before the venue has its place record,
-- so place_pool_id is NULL (the fixture-shape guard below holds this to the
-- wizard's real writer).
INSERT INTO public.venue_availability_config(brand_id,place_pool_id,venue_id,service_periods,turn_times,buffer_minutes,slot_granularity_minutes,
  advance_window_days,min_notice_minutes,iana_timezone,iana_timezone_source)
VALUES('45720000-0000-4000-8000-000000000003',NULL,'45720000-0000-4000-8000-000000000020',
  '[{"day":1}]','{"2":90}',20,30,60,120,'Africa/Lagos','operator');
INSERT INTO public.venue_features(venue_id,brand_id,feature_key,enabled)
SELECT '45720000-0000-4000-8000-000000000020','45720000-0000-4000-8000-000000000003',k,true
FROM unnest(ARRAY['entry','events_here','group_packages','menu','private_hire']) k;
INSERT INTO public.place_discovery_price_ranges(place_pool_id,brand_id,venue_id,status,source_min_minor,source_currency_code,source_type)
VALUES('45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000020',
  'active',500000,'USD','business_authored');
INSERT INTO public.feature_flags(flag_key,is_enabled,description) VALUES('STAY_VENUE_AUTHORING',true,'#4572 fixture')
ON CONFLICT(flag_key) DO UPDATE SET is_enabled=true;

-- Everything a rename must never touch, read as the table owner.
CREATE FUNCTION pg_temp.t4572_protected() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'cover',(SELECT jsonb_build_object('url',cover_media_url,'type',cover_media_type,'poster',cover_media_poster_url,
        'color',theme_color_override,'font',theme_font_override,'animation',theme_animation_override)
      FROM public.venue_listings WHERE id='45720000-0000-4000-8000-000000000020'),
    'features',(SELECT jsonb_agg(to_jsonb(f) ORDER BY feature_key) FROM public.venue_features f
      WHERE venue_id='45720000-0000-4000-8000-000000000020'),
    'ranges',(SELECT jsonb_agg(to_jsonb(r) ORDER BY place_pool_id) FROM public.place_discovery_price_ranges r
      WHERE place_pool_id='45720000-0000-4000-8000-000000000010'),
    'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY created_at,id) FROM public.place_discovery_price_range_revisions r
      WHERE place_pool_id='45720000-0000-4000-8000-000000000010'),
    'availability',(SELECT to_jsonb(a) FROM public.venue_availability_config a
      WHERE venue_id='45720000-0000-4000-8000-000000000020'),
    'settings',(SELECT to_jsonb(s) FROM public.venue_reservation_settings s
      WHERE venue_id='45720000-0000-4000-8000-000000000020'));
$f$;
CREATE FUNCTION pg_temp.t4572_identity() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'venue',(SELECT to_jsonb(v) FROM public.venue_listings v WHERE id='45720000-0000-4000-8000-000000000020'),
    'pool',(SELECT to_jsonb(p) FROM public.place_pool p WHERE id='45720000-0000-4000-8000-000000000010'),
    'pipeline',(SELECT to_jsonb(s) FROM public.brand_place_pipeline_state s WHERE venue_id='45720000-0000-4000-8000-000000000020'),
    'audits',(SELECT count(*) FROM public.venue_identity_correction_audit WHERE corrected_venue_id='45720000-0000-4000-8000-000000000020'));
$f$;
CREATE TEMP TABLE t4572_mark(k text PRIMARY KEY, v jsonb);
GRANT SELECT, INSERT, UPDATE ON t4572_mark TO authenticated;

-- Fixture-shape guard: T1's fixture rows must have the shape the Host wizard's
-- own writer (biz_create_venue_listing, before the place record exists) gives
-- them. A fixture that is kinder than the wizard (for example an availability
-- row that already names the place) hid the NULL place_pool_id gap once.
CREATE FUNCTION pg_temp.t4572_shape(p_venue uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'hours',(SELECT count(*) FROM public.brand_hours h JOIN public.venue_listings v ON v.id=h.venue_id
             WHERE h.venue_id=p_venue AND h.brand_id=v.brand_id),
    'pipeline',(SELECT count(*) FROM public.brand_place_pipeline_state s JOIN public.venue_listings v ON v.id=s.venue_id
             WHERE s.venue_id=p_venue AND s.brand_id=v.brand_id),
    'availability',(SELECT jsonb_agg(jsonb_build_object('brand',a.brand_id=v.brand_id,'pool_null',a.place_pool_id IS NULL))
             FROM public.venue_availability_config a JOIN public.venue_listings v ON v.id=a.venue_id WHERE a.venue_id=p_venue),
    'settings',(SELECT count(*) FROM public.venue_reservation_settings WHERE venue_id=p_venue),
    'claim',(SELECT claim_status FROM public.venue_listings WHERE id=p_venue));
$f$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $probe$
DECLARE v_id uuid;
BEGIN
  v_id := public.biz_create_venue_listing(
    '45720000-0000-4000-8000-000000000003','Shape probe','shapeprobe4572','',
    '',6.45,3.40,'Lagos','NG','2 Probe Road','play','','',
    'https://example.test/brand_covers/45720000-0000-4000-8000-000000000003/probe.jpg','image',
    (SELECT jsonb_agg(jsonb_build_object('weekday',d,'open_time','09:00','close_time','17:00','is_closed',false) ORDER BY d)
       FROM generate_series(0,6) d),
    NULL,'exact','#112233','','','',NULL);
  INSERT INTO t4572_mark VALUES('probe', to_jsonb(v_id::text));
END
$probe$;
RESET ROLE;
DO $shape$
DECLARE v_probe jsonb := pg_temp.t4572_shape(((SELECT v FROM t4572_mark WHERE k='probe')#>>'{}')::uuid);
  v_fixture jsonb := pg_temp.t4572_shape('45720000-0000-4000-8000-000000000020');
BEGIN
  IF v_probe IS DISTINCT FROM v_fixture THEN
    RAISE EXCEPTION '#4572 fixture shape differs from what the Host wizard writes: wizard % vs fixture %', v_probe, v_fixture;
  END IF;
END
$shape$;
DELETE FROM t4572_mark WHERE k='probe';

INSERT INTO t4572_mark VALUES('protected', pg_temp.t4572_protected()), ('identity', pg_temp.t4572_identity());

-- ── T1 a wizard venue is renamed and rolled back ─────────────────────────────
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t1$
DECLARE p jsonb; r jsonb; lane jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  IF p->>'ok' IS DISTINCT FROM 'true' OR p->>'eligible' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION '#4572 T1a a wizard venue must be eligible: %', p;
  END IF;
  IF p->>'category_locked' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION '#4572 T1b a venue with features must report category_locked: %', p;
  END IF;
  FOR lane IN SELECT * FROM jsonb_array_elements(p->'dependency_counts') LOOP
    IF (lane->>'safe_label', lane->>'count', lane->>'classification') IN (
        ('required_features','5','allowed_baseline'),('required_price_range','1','allowed_baseline'),
        ('price_range_history','1','allowed_baseline')) THEN
      INSERT INTO t4572_mark VALUES('lane:'||(lane->>'safe_label'), lane);
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM t4572_mark WHERE k LIKE 'lane:%') <> 3 THEN
    RAISE EXCEPTION '#4572 T1c the three wizard lanes must be counted as allowed baseline: %', p->'dependency_counts';
  END IF;
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Club','harmattanclub','play','Fix the typo in the venue name',
    '45720000-0000-4000-8000-000000000101',p->>'schema_fingerprint',p->>'state_fingerprint');
  IF r->>'ok' IS DISTINCT FROM 'true' OR r#>>'{after,name}' <> 'Harmattan Club' OR r#>>'{after,slug}' <> 'harmattanclub'
     OR r#>>'{after,category}' <> 'play' THEN
    RAISE EXCEPTION '#4572 T1d name and slug correction failed: %', r;
  END IF;
  IF r#>>'{reset,pipeline}' <> 'true' OR r#>>'{reset,reservations}' <> 'false' OR r#>>'{reset,availability}' <> 'false' THEN
    RAISE EXCEPTION '#4572 T1e the result must say only the pipeline was reset: %', r;
  END IF;
  INSERT INTO t4572_mark VALUES('t1_audit', to_jsonb(r->>'audit_id'));
END
$t1$;
RESET ROLE;
DO $t1check$
DECLARE v_audit public.venue_identity_correction_audit%ROWTYPE;
BEGIN
  IF pg_temp.t4572_protected() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='protected') THEN
    RAISE EXCEPTION '#4572 T1f cover, theme, features, price range, revisions or availability changed: % vs %',
      pg_temp.t4572_protected(), (SELECT v FROM t4572_mark WHERE k='protected');
  END IF;
  IF (SELECT name||'|'||slug FROM public.venue_listings WHERE id='45720000-0000-4000-8000-000000000020') <> 'Harmattan Club|harmattanclub'
     OR (SELECT name FROM public.place_pool WHERE id='45720000-0000-4000-8000-000000000010') <> 'Harmattan Club'
     OR (SELECT business_authoring_inputs#>>'{tier1,name}' FROM public.place_pool WHERE id='45720000-0000-4000-8000-000000000010') <> 'Harmattan Club'
     OR (SELECT status FROM public.brand_place_pipeline_state WHERE venue_id='45720000-0000-4000-8000-000000000020') <> 'processing' THEN
    RAISE EXCEPTION '#4572 T1g the venue and its place record were not renamed';
  END IF;
  SELECT * INTO v_audit FROM public.venue_identity_correction_audit WHERE request_id='45720000-0000-4000-8000-000000000101';
  IF NOT FOUND OR v_audit.actor_kind <> 'brand_owner' OR jsonb_typeof(v_audit.before_state->'settings') <> 'null'
     OR jsonb_typeof(v_audit.after_state->'settings') <> 'null' THEN
    RAISE EXCEPTION '#4572 T1h the audit row is missing or does not record settings as null: %', to_jsonb(v_audit);
  END IF;
END
$t1check$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t1rollback$
DECLARE p jsonb; r jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmatan Club','harmatanclub','play','Undo the fixture correction',
    '45720000-0000-4000-8000-000000000102',p->>'schema_fingerprint',p->>'state_fingerprint','rollback',
    ((SELECT v FROM t4572_mark WHERE k='t1_audit')#>>'{}')::uuid);
  IF r->>'ok' IS DISTINCT FROM 'true' OR r#>>'{after,name}' <> 'Harmatan Club' OR r#>>'{after,slug}' <> 'harmatanclub' THEN
    RAISE EXCEPTION '#4572 T1i rollback failed: %', r;
  END IF;
END
$t1rollback$;
RESET ROLE;
DO $t1after$
BEGIN
  IF pg_temp.t4572_protected() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='protected') THEN
    RAISE EXCEPTION '#4572 T1j the rollback touched cover, features, price range or availability';
  END IF;
  IF (SELECT name||'|'||slug FROM public.venue_listings WHERE id='45720000-0000-4000-8000-000000000020') <> 'Harmatan Club|harmatanclub'
     OR (SELECT count(*) FROM public.venue_identity_correction_audit WHERE corrected_venue_id='45720000-0000-4000-8000-000000000020') <> 2 THEN
    RAISE EXCEPTION '#4572 T1k rollback did not restore the name and slug with one more audit row';
  END IF;
END
$t1after$;

-- ── T2 the type is locked once features exist ────────────────────────────────
SAVEPOINT t2;
INSERT INTO public.venue_features(venue_id,brand_id,feature_key,enabled)
VALUES('45720000-0000-4000-8000-000000000020','45720000-0000-4000-8000-000000000003','stays',false);
UPDATE t4572_mark SET v=pg_temp.t4572_protected() WHERE k='protected';
UPDATE t4572_mark SET v=pg_temp.t4572_identity() WHERE k='identity';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t2$
DECLARE p jsonb; r jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  IF p->>'eligible' IS DISTINCT FROM 'true' OR p->>'category_locked' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION '#4572 T2a preview must stay eligible and type-locked: %', p;
  END IF;
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Stay','harmattanstay','stay','Try to change the type',
    '45720000-0000-4000-8000-000000000201',p->>'schema_fingerprint',p->>'state_fingerprint');
  IF r->>'ok' IS DISTINCT FROM 'false' OR r->>'code' IS DISTINCT FROM 'CATEGORY_LOCKED' THEN
    RAISE EXCEPTION '#4572 T2b a type change on a venue with features must be CATEGORY_LOCKED: %', r;
  END IF;
END
$t2$;
RESET ROLE;
DO $t2check$
BEGIN
  IF pg_temp.t4572_protected() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='protected')
     OR pg_temp.t4572_identity() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='identity') THEN
    RAISE EXCEPTION '#4572 T2c CATEGORY_LOCKED wrote something (venue, pool, pipeline, features or audit)';
  END IF;
  IF (SELECT version FROM public.venue_features WHERE venue_id='45720000-0000-4000-8000-000000000020' AND feature_key='stays') <> 1 THEN
    RAISE EXCEPTION '#4572 T2d the stays feature row was rewritten';
  END IF;
END
$t2check$;
DELETE FROM public.venue_features WHERE venue_id='45720000-0000-4000-8000-000000000020';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t2free$
DECLARE p jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  IF p->>'eligible' IS DISTINCT FROM 'true' OR p->>'category_locked' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION '#4572 T2e a venue with no features is not type-locked: %', p;
  END IF;
END
$t2free$;
RESET ROLE;
ROLLBACK TO SAVEPOINT t2;

-- ── T3 a rename leaves reservations (and the table reservations feature) on ──
SAVEPOINT t3;
INSERT INTO public.venue_features(venue_id,brand_id,feature_key,enabled)
VALUES('45720000-0000-4000-8000-000000000020','45720000-0000-4000-8000-000000000003','table_reservations',true);
INSERT INTO public.venue_reservation_settings(brand_id,place_pool_id,venue_id,reservations_enabled,fee_enabled,fee_amount_cents,fee_currency,
  fee_refundable,cancel_cutoff_hours,no_show_fee_policy)
VALUES('45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000010','45720000-0000-4000-8000-000000000020',
  true,true,900,'USD',false,48,'none');
UPDATE t4572_mark SET v=pg_temp.t4572_protected() WHERE k='protected';
-- Sentinel: any UPDATE writes a new row version, so the physical row address
-- (ctid) of the settings and availability rows moves even when the values and
-- (inside one transaction) now() do not. A rename and its rollback must leave
-- both rows where they are.
CREATE FUNCTION pg_temp.t4572_rows() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'settings',(SELECT ctid::text FROM public.venue_reservation_settings WHERE venue_id='45720000-0000-4000-8000-000000000020'),
    'availability',(SELECT ctid::text FROM public.venue_availability_config WHERE venue_id='45720000-0000-4000-8000-000000000020'));
$f$;
INSERT INTO t4572_mark VALUES('t3_rows', pg_temp.t4572_rows());
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t3$
DECLARE p jsonb; r jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  IF p->>'eligible' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '#4572 T3a a venue with settings must be eligible: %', p; END IF;
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Club','harmattanclub','play','Rename only',
    '45720000-0000-4000-8000-000000000301',p->>'schema_fingerprint',p->>'state_fingerprint');
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '#4572 T3b rename with settings failed: %', r; END IF;
  INSERT INTO t4572_mark VALUES('t3_audit', to_jsonb(r->>'audit_id'));
END
$t3$;
RESET ROLE;
DO $t3check$
BEGIN
  IF pg_temp.t4572_protected() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='protected') THEN
    RAISE EXCEPTION '#4572 T3c the rename reset reservation settings or flipped a feature: %', pg_temp.t4572_protected();
  END IF;
  IF NOT (SELECT reservations_enabled FROM public.venue_reservation_settings WHERE venue_id='45720000-0000-4000-8000-000000000020')
     OR NOT (SELECT enabled FROM public.venue_features WHERE venue_id='45720000-0000-4000-8000-000000000020' AND feature_key='table_reservations') THEN
    RAISE EXCEPTION '#4572 T3d table reservations were switched off by a rename';
  END IF;
  IF pg_temp.t4572_rows() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='t3_rows') THEN
    RAISE EXCEPTION '#4572 T3g the rename rewrote the settings or availability row: % vs %',
      pg_temp.t4572_rows(), (SELECT v FROM t4572_mark WHERE k='t3_rows');
  END IF;
END
$t3check$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t3rollback$
DECLARE p jsonb; r jsonb;
BEGIN
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmatan Club','harmatanclub','play','Undo rename only',
    '45720000-0000-4000-8000-000000000302',p->>'schema_fingerprint',p->>'state_fingerprint','rollback',
    ((SELECT v FROM t4572_mark WHERE k='t3_audit')#>>'{}')::uuid);
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '#4572 T3e rollback with settings failed: %', r; END IF;
END
$t3rollback$;
RESET ROLE;
DO $t3after$
BEGIN
  IF pg_temp.t4572_protected() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='protected') THEN
    RAISE EXCEPTION '#4572 T3f the rollback rewrote reservation settings or availability it never changed';
  END IF;
  IF pg_temp.t4572_rows() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='t3_rows') THEN
    RAISE EXCEPTION '#4572 T3h the rollback rewrote the settings or availability row it never changed: % vs %',
      pg_temp.t4572_rows(), (SELECT v FROM t4572_mark WHERE k='t3_rows');
  END IF;
END
$t3after$;
ROLLBACK TO SAVEPOINT t3;

-- ── T4 what a rename could break is still refused ────────────────────────────
CREATE FUNCTION pg_temp.t4572_code() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p jsonb;
BEGIN
  PERFORM set_config('role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
  p := public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020');
  PERFORM set_config('role','postgres',true);
  RETURN COALESCE(p->>'code','ok');
END
$f$;
DO $t4$
DECLARE v_code text; v_rec uuid;
BEGIN
  IF pg_temp.t4572_code() <> 'ok' THEN RAISE EXCEPTION '#4572 T4 baseline must be eligible'; END IF;

  BEGIN
    INSERT INTO public.venue_spaces(venue_id,brand_id,name,capacity_seated)
    VALUES('45720000-0000-4000-8000-000000000020','45720000-0000-4000-8000-000000000003','Main room',40);
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4a a venue with a space: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    UPDATE public.place_discovery_price_ranges SET venue_id=NULL, source_type='provider'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4b a price range on this pool for no venue: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    INSERT INTO public.place_discovery_price_ranges(place_pool_id,brand_id,venue_id,status,source_min_minor,source_currency_code,source_type)
    VALUES('45720000-0000-4000-8000-000000000011','45720000-0000-4000-8000-000000000003',NULL,'active',100,'USD','provider');
    UPDATE public.place_discovery_price_ranges SET venue_id=NULL, source_type='provider'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    UPDATE public.place_discovery_price_ranges SET venue_id='45720000-0000-4000-8000-000000000020', source_type='business_authored'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000011';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4c two price ranges (this pool and this venue): %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    UPDATE public.place_discovery_price_ranges SET brand_id='45720000-0000-4000-8000-000000000004'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4d a price range of another brand: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    INSERT INTO public.brand_currency_reconciliations(brand_id,to_currency_code,reason,status)
    VALUES('45720000-0000-4000-8000-000000000003','USD','bank_attached','pending') RETURNING id INTO v_rec;
    UPDATE public.place_discovery_price_range_revisions SET reconciliation_id=v_rec
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4e a reconciled price revision: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    INSERT INTO public.event_cover_video_jobs(brand_id,requested_by,provider,status,apply_mode,trim_start_ms,trim_end_ms,target_kind,venue_id)
    VALUES('45720000-0000-4000-8000-000000000003','45720000-0000-4000-8000-000000000001','bunny','created','draft_auto',0,5000,'venue',
      '45720000-0000-4000-8000-000000000020');
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4f a venue video cover job: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    UPDATE public.place_discovery_price_ranges SET status='reconciliation_required'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4h a price range waiting for reconciliation: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    UPDATE public.place_discovery_price_ranges SET source_type='reconciled_conversion'
    WHERE place_pool_id='45720000-0000-4000-8000-000000000010';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'DEPENDENCY_NOT_EMPTY' THEN RAISE EXCEPTION '#4572 T4i a price range that is not host-authored: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  BEGIN
    UPDATE public.venue_listings SET rejection_reason='Duplicate listing' WHERE id='45720000-0000-4000-8000-000000000020';
    v_code := pg_temp.t4572_code();
    IF v_code <> 'POOL_INELIGIBLE' THEN RAISE EXCEPTION '#4572 T4g a rejected venue: %', v_code; END IF;
    RAISE EXCEPTION USING ERRCODE='P4572', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P4572' THEN NULL; END;

  IF pg_temp.t4572_code() <> 'ok' THEN RAISE EXCEPTION '#4572 T4 every refusal must undo cleanly'; END IF;
END
$t4$;

-- ── T5 a feature edit between preview and correct is stale ───────────────────
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t5preview$
BEGIN
  INSERT INTO t4572_mark VALUES('t5_preview', public.preview_pending_venue_identity_correction('45720000-0000-4000-8000-000000000020'));
END
$t5preview$;
RESET ROLE;
UPDATE public.venue_features SET settings='{"note":"edited"}'::jsonb
WHERE venue_id='45720000-0000-4000-8000-000000000020' AND feature_key='menu';
UPDATE t4572_mark SET v=pg_temp.t4572_identity() WHERE k='identity';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','45720000-0000-4000-8000-000000000001',true);
DO $t5$
DECLARE p jsonb := (SELECT v FROM t4572_mark WHERE k='t5_preview'); r jsonb;
BEGIN
  r := public.correct_pending_venue_identity(
    '45720000-0000-4000-8000-000000000020',(p->>'brand_id')::uuid,(p->>'place_pool_id')::uuid,
    (p#>>'{current,updated_at}')::timestamptz,p#>>'{current,name}',p#>>'{current,slug}',p#>>'{current,category}',
    'Harmattan Club','harmattanclub','play','Stale rename',
    '45720000-0000-4000-8000-000000000501',p->>'schema_fingerprint',p->>'state_fingerprint');
  IF r->>'code' IS DISTINCT FROM 'STALE_VERSION' THEN
    RAISE EXCEPTION '#4572 T5a a feature edit after the preview must be STALE_VERSION: %', r;
  END IF;
END
$t5$;
RESET ROLE;
DO $t5check$
BEGIN
  IF pg_temp.t4572_identity() IS DISTINCT FROM (SELECT v FROM t4572_mark WHERE k='identity') THEN
    RAISE EXCEPTION '#4572 T5b the stale correction wrote something';
  END IF;
END
$t5check$;

ROLLBACK;
