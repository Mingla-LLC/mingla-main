-- #4943 step A2.2 (20290305114943): Discover filter counts in one pass give
-- the same answer as counting each option with its own read. BEGIN ... ROLLBACK.
--
-- MINGLA-INVARIANT: I-4943-FACETS-PARITY | issue #4943 | every Events and Experiences facet count from the one-pass discover_v2_facets_exact equals the per-option discover_v2_option_count answer (no-filter possible count and filters-minus-own-group count) for the same request.
--
-- The oracle below is the legacy option loop for Events and Experiences from
-- the production body before 20290305114943 (read with pg_get_functiondef,
-- 19 Dec 2026): each option counted by discover_v2_option_count, which runs
-- the full discover_v2_items read. Those two functions are unchanged by this
-- migration, so the oracle is the old answer.
--
-- FAILS-ON-REVERT: against the old body S-1 fails (it still loops
-- discover_v2_option_count per Events option). Any drift in tag (OR within a
-- group, AND across groups), window, price band, free or collection-gate rules
-- turns P-1 / P-2 red.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public.t4943fp_ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'T4943FP FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$f$;

-- Legacy per-option groups for events / experiences (the old loops verbatim,
-- returning v_groups).
CREATE FUNCTION public.t4943fp_legacy_groups(p_city_names text[], p_lat double precision, p_lng double precision, p_tz text, p_kind text, p_filters jsonb, p_currency text)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $f$
DECLARE
  v_groups jsonb:='[]'::jsonb; v_options jsonb; v_option text; v_count bigint; v_possible bigint;
  v_base jsonb:=jsonb_build_object('_countryCode',p_filters->'_countryCode','_priceCatalog',COALESCE(p_filters->'_priceCatalog','{}'::jsonb));
  v_edges jsonb; v_i integer; v_key text; v_group text; v_multi boolean; v_candidates text[];
BEGIN
  IF p_kind='events' THEN
    FOR v_group,v_key,v_multi,v_candidates IN
      SELECT * FROM (VALUES
        ('when','when',false,ARRAY['tomorrow','weekend']::text[]),
        ('partyType','partyTypes',true,ARRAY['birthday-party','rooftop-party','club-night','house-party','warehouse-party','beach-party','pool-party','boat-party','themed-party','corporate-event','graduation-party','holiday-party','networking-event','rave','festival','exhibition','opening','talk','workshop','screening','class','kids-family','market','tour','performance','tasting']::text[]),
        ('vibe','vibeTags',true,ARRAY['energetic','chill','intimate','wild','classy','casual','upscale','underground','mainstream','artsy','social','exclusive','laid-back','vibrant','retro','futuristic']::text[]),
        ('music','musicGenres',true,ARRAY['electronic-edm','house','hiphop-rap','pop','rock','latin','afrobeats','afro-house','amapiano','gospel','rnb-soul','disco-funk','reggae-dancehall','indie','country','jazz','classical','mixed-variety']::text[])
      ) x(group_id,key_id,is_multi,candidates)
    LOOP
      v_options:='[]'::jsonb;
      FOREACH v_option IN ARRAY v_candidates LOOP
        v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,v_key,v_option,v_multi);
        IF v_possible>0 THEN
          v_count:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,v_key,v_option,v_multi);
          v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',v_count));
        END IF;
      END LOOP;
      IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id',v_group,'multi',v_multi,'options',v_options)); END IF;
    END LOOP;
  ELSE
    FOR v_group,v_key,v_multi,v_candidates IN
      SELECT * FROM (VALUES
        ('when','when',false,ARRAY['tomorrow','weekend']::text[]),
        ('goodFor','goodFor',true,ARRAY['adventurous','first-date','romantic','group-fun']::text[])
      ) x(group_id,key_id,is_multi,candidates)
    LOOP
      v_options:='[]'::jsonb;
      FOREACH v_option IN ARRAY v_candidates LOOP
        v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,v_key,v_option,v_multi);
        IF v_possible>0 THEN
          v_count:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,v_key,v_option,v_multi);
          v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',v_count));
        END IF;
      END LOOP;
      IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id',v_group,'multi',v_multi,'options',v_options)); END IF;
    END LOOP;
  END IF;
  v_options:='[]'::jsonb;
  FOREACH v_option IN ARRAY (CASE WHEN p_kind='events' THEN ARRAY['free_rsvp','free_ticket'] ELSE ARRAY['free'] END) LOOP
    v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,'price',v_option,true);
    IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
      public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,'price',v_option,true))); END IF;
  END LOOP;
  v_edges:=p_filters->'_priceCatalog'->p_kind->upper(p_currency);
  IF jsonb_typeof(v_edges)='array' THEN
    FOR v_i IN 1..jsonb_array_length(v_edges)+1 LOOP
      v_option:='band_'||v_i::text;
      v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,'price',v_option,true);
      IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
        public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,'price',v_option,true))); END IF;
    END LOOP;
  END IF;
  IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','price','multi',true,'options',v_options)); END IF;
  RETURN v_groups;
END
$f$;

-- ---------------------------------------------------------------------------
-- Fixture: one collecting USD brand in "T4943F City" with tagged events and
-- experiences spread over tomorrow, the weekend, later and beyond the 120-day
-- horizon; free, RSVP, band 1 and band 2 prices; one paid experience on a
-- brand that cannot collect (dropped by the gate).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_owner uuid := '49430000-0000-4000-f100-000000000001';
  v_brand uuid := '49430000-0000-4000-f100-000000000002';
  v_owner2 uuid := '49430000-0000-4000-f100-000000000003';
  v_brand2 uuid := '49430000-0000-4000-f100-000000000004';
  t_tom timestamptz := lower(public.discover_v2_window('tomorrow', 'UTC', now())) + interval '13 hours';
  t_wkd timestamptz := lower(public.discover_v2_window('weekend', 'UTC', now())) + interval '3 hours';
  t_later timestamptz := date_trunc('hour', now()) + interval '20 days';
  t_far timestamptz := date_trunc('hour', now()) + interval '200 days';
  r record;
  v_n integer := 0;
BEGIN
  INSERT INTO auth.users(id,email) VALUES (v_owner,'t4943fp-owner@example.test'), (v_owner2,'t4943fp-owner2@example.test');
  INSERT INTO public.profiles(id,email) VALUES (v_owner,'t4943fp-owner@example.test'), (v_owner2,'t4943fp-owner2@example.test');
  INSERT INTO public.creator_accounts(id,created_at,updated_at) VALUES (v_owner,now(),now()), (v_owner2,now(),now());
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,paystack_subaccount_code,created_at,updated_at)
    VALUES (v_brand,v_owner,'T4943F brand','t4943fp-brand','USD','ACCT_t4943fp',now(),now());
  -- A brand with no payout account: its paid tiers are not collectable.
  INSERT INTO public.brands(id,account_id,name,slug,default_currency,created_at,updated_at)
    VALUES (v_brand2,v_owner2,'T4943F no-collect','t4943fp-nocollect','USD',now(),now());
  INSERT INTO public.admin_internal_brands(brand_id,is_internal,reason,marked_by)
    VALUES (v_brand,false,'#4943 facets fixture','pg17'), (v_brand2,false,'#4943 facets fixture','pg17');
  PERFORM public.t4943fp_ok(public.pg_brand_can_collect(v_brand), 'F-0 the fixture brand can collect');

  -- Events: id suffix, type, party, vibe, music, dates, tier prices (0 = free).
  FOR r IN SELECT * FROM (VALUES
    (11,'event',ARRAY['rave','festival'],ARRAY['energetic'],ARRAY['house','afrobeats'],ARRAY[t_tom],ARRAY[1500]),
    (12,'event',ARRAY['rave'],ARRAY['chill','intimate'],ARRAY['jazz'],ARRAY[t_wkd],ARRAY[0,2500]),
    (13,'event',ARRAY['club-night','house-party'],ARRAY['energetic','wild'],ARRAY['amapiano'],ARRAY[t_later],ARRAY[150000]),
    -- events.party_types and music_genres are NOT NULL: "no tags" is the empty array.
    (14,'event',ARRAY['festival'],ARRAY[]::text[],ARRAY[]::text[],ARRAY[t_tom,t_later],ARRAY[800]),
    (15,'rsvp',ARRAY['talk'],ARRAY['chill'],ARRAY['jazz'],ARRAY[t_later],ARRAY[0]),
    (16,'event',ARRAY['rave','tasting'],ARRAY['classy'],ARRAY['pop'],ARRAY[t_far],ARRAY[1200]),
    (17,'event',ARRAY['market'],ARRAY['social'],ARRAY['house'],ARRAY[t_wkd,t_later],ARRAY[99999,100000]),
    (18,'event',ARRAY['rave','market'],ARRAY['social','chill'],ARRAY['house','jazz'],ARRAY[t_tom,t_wkd],ARRAY[0]),
    (19,'event',ARRAY[]::text[],ARRAY['energetic'],ARRAY['afrobeats'],ARRAY[t_later],ARRAY[3000])
  ) x(k,typ,pt,vt,mg,dates,prices) LOOP
    INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,
        city,published_at,party_types,vibe_tags,music_genres,rsvp_discoverable,created_at,updated_at)
      VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,v_brand,v_owner,'T4943F event '||r.k,'t4943fp-event-'||r.k,
        r.typ,'scheduled','public','UTC','USD','T4943F City',now(),r.pt,r.vt,r.mg,(r.typ='rsvp'),now(),now());
    v_n := 0;
    FOR i IN 1..cardinality(r.dates) LOOP
      INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
        VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,r.dates[i],r.dates[i]+interval '4 hours','UTC',i=1,'d'||i);
    END LOOP;
    FOR i IN 1..cardinality(r.prices) LOOP
      INSERT INTO public.ticket_types(event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
          min_purchase_qty,max_purchase_qty,available_online,available_in_person,display_order)
        VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,'Tier '||i,r.prices[i],'USD',r.prices[i]=0,50,false,1,4,true,false,i);
    END LOOP;
  END LOOP;

  -- Experiences: id suffix, brand, intents, dates, tier prices.
  FOR r IN SELECT * FROM (VALUES
    (31,v_brand,ARRAY['romantic','first-date'],ARRAY[t_tom,t_later],ARRAY[1500]),
    (32,v_brand,ARRAY['group-fun'],ARRAY[t_wkd],ARRAY[0]),
    (33,v_brand,ARRAY['adventurous','romantic'],ARRAY[t_later],ARRAY[150000]),
    (34,v_brand,ARRAY['first-date'],ARRAY[t_tom],ARRAY[500]),
    (35,v_brand2,ARRAY['romantic'],ARRAY[t_tom],ARRAY[900]),
    (36,v_brand,ARRAY['group-fun','romantic'],ARRAY[t_wkd,t_far],ARRAY[0,700])
  ) x(k,brand,intents,dates,prices) LOOP
    INSERT INTO public.events(id,brand_id,created_by,title,slug,event_type,status,visibility,timezone,currency,
        city,published_at,experience_intents,capacity_scope,booking_spacing_minutes,min_notice_minutes,created_at,updated_at)
      VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,r.brand,CASE WHEN r.brand=v_brand THEN v_owner ELSE v_owner2 END,
        'T4943F experience '||r.k,'t4943fp-exp-'||r.k,'experience','scheduled','public','UTC','USD','T4943F City',now(),
        r.intents,'total',60,120,now(),now());
    INSERT INTO public.experience_stops(event_id,stop_order,place_name,address,city,country_code,lat,lng)
      VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,0,'Stop '||r.k,'Somewhere','T4943F City','NG',6.45,3.40);
    FOR i IN 1..cardinality(r.dates) LOOP
      INSERT INTO public.event_dates(event_id,start_at,end_at,timezone,is_master,occurrence_key)
        VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,r.dates[i],r.dates[i]+interval '1 hour','UTC',i=1,'d'||i);
    END LOOP;
    FOR i IN 1..cardinality(r.prices) LOOP
      INSERT INTO public.ticket_types(event_id,name,price_cents,currency,is_free,quantity_total,is_unlimited,
          min_purchase_qty,max_purchase_qty,available_online,available_in_person,display_order)
        VALUES (('49430000-0000-4000-f1e0-0000000000'||r.k)::uuid,'Place '||i,r.prices[i],'USD',r.prices[i]=0,10,false,1,4,true,false,i);
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- S. Shape.
-- ---------------------------------------------------------------------------
SELECT public.t4943fp_ok(
  position('v_base,v_key,v_option,v_multi' IN pg_get_functiondef('public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)'::regprocedure)) = 0
  AND position('discover_v2_event_base' IN pg_get_functiondef('public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)'::regprocedure)) > 0
  AND NOT has_function_privilege('anon', 'public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.discover_v2_facets_exact(text[],double precision,double precision,double precision,text,text,jsonb,text)', 'EXECUTE'),
  'S-1 Events and Experiences options no longer run one full read each; grants unchanged');

-- ---------------------------------------------------------------------------
-- P. Parity over the filter combinations the Explorer sends (the edge adds
-- _priceCatalog for Events / Experiences and _countryCode).
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE t4943fp_case (id serial, kind text, tz text, filters jsonb) ON COMMIT DROP;
INSERT INTO t4943fp_case (kind, tz, filters)
SELECT k, tz, f || jsonb_build_object('_countryCode', 'NG', '_priceCatalog',
         '{"events":{"USD":[100000]},"experiences":{"USD":[100000]}}'::jsonb)
FROM (VALUES ('UTC'), ('Africa/Lagos')) z(tz)
CROSS JOIN (VALUES
  ('events', '{}'::jsonb),
  ('events', '{"when":"tomorrow"}'),
  ('events', '{"when":"weekend"}'),
  ('events', '{"partyTypes":["rave","festival"]}'),
  ('events', '{"partyTypes":["rave"],"vibeTags":["chill","energetic"]}'),
  ('events', '{"musicGenres":["house"],"price":["free_ticket","band_1"]}'),
  ('events', '{"when":"weekend","price":["band_2","free_ticket"],"vibeTags":["chill"]}'),
  ('events', '{"price":["free_rsvp"]}'),
  ('events', '{"partyTypes":["market"],"musicGenres":["house"],"vibeTags":["social"],"when":"weekend"}'),
  ('events', '{"when":"","partyTypes":[],"price":[]}'),
  ('experiences', '{}'),
  ('experiences', '{"goodFor":["romantic"]}'),
  ('experiences', '{"when":"tomorrow","price":["free"]}'),
  ('experiences', '{"goodFor":["first-date","romantic"],"price":["band_1"]}'),
  ('experiences', '{"when":"weekend"}'),
  ('experiences', '{"price":["band_2","free"],"goodFor":["group-fun"]}')
) c(k, f);
-- Without a price catalog (no band options) and without a country.
INSERT INTO t4943fp_case (kind, tz, filters) VALUES
  ('events', 'UTC', '{"partyTypes":["rave"]}'), ('experiences', 'UTC', '{"goodFor":["romantic"]}');

CREATE TEMP TABLE t4943fp_result ON COMMIT DROP AS
SELECT c.id, c.kind, c.filters,
  public.discover_v2_facets_exact(ARRAY['T4943F City'], 6.45, 3.40, 50, c.tz, c.kind, c.filters, 'USD') AS got,
  public.t4943fp_legacy_groups(ARRAY['T4943F City'], 6.45, 3.40, c.tz, c.kind, c.filters, 'USD') AS want
FROM t4943fp_case c;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM t4943fp_result WHERE got->'groups' IS DISTINCT FROM want ORDER BY id LOOP
    RAISE WARNING 'case % % %: got % want %', r.id, r.kind, r.filters, r.got->'groups', r.want;
  END LOOP;
END $$;
SELECT public.t4943fp_ok(
  (SELECT count(*) FROM t4943fp_result) = 34
  AND NOT EXISTS (SELECT 1 FROM t4943fp_result WHERE got->'groups' IS DISTINCT FROM want),
  'P-1 every Events and Experiences facet group, option, order and count equals the per-option legacy answer (34 requests)');

-- Anti-vacuity: the fixture really produces counts that differ between the
-- possible and the current answer, and every group kind appears.
SELECT public.t4943fp_ok(
  (SELECT bool_and(jsonb_array_length(want) >= 3) FROM t4943fp_result WHERE kind = 'events' AND filters ? '_priceCatalog')
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'events' AND g->>'id' = 'price' AND o->>'id' = 'band_2')
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'events' AND g->>'id' = 'price' AND o->>'id' = 'free_rsvp')
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'events' AND g->>'id' = 'partyType' AND o->>'id' = 'rave' AND (o->>'count')::int >= 2)
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'events' AND r.filters ? 'vibeTags' AND (o->>'count')::int = 0)
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g
              WHERE r.kind = 'events' AND g->>'id' = 'when')
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'experiences' AND g->>'id' = 'goodFor' AND o->>'id' = 'romantic' AND (o->>'count')::int >= 2)
  AND EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g
              WHERE r.kind = 'experiences' AND g->>'id' = 'price')
  AND NOT EXISTS (SELECT 1 FROM t4943fp_result r, jsonb_array_elements(r.want) g, jsonb_array_elements(g->'options') o
              WHERE r.kind = 'events' AND g->>'id' = 'partyType' AND o->>'id' = 'tasting'),
  'P-2 non-vacuous: price bands, RSVP, tags, when and goodFor all counted; zero counts kept; past-horizon tags absent');

-- The rest of the answer (kinds, selected, cityKey) is still the items-based answer.
SELECT public.t4943fp_ok(
  (SELECT bool_and((r.got->'selected'->>'total')::bigint = COALESCE((public.discover_v2_items(c.kind, ARRAY['T4943F City'], 6.45, 3.40,
      public.discover_v2_radius_km(c.kind), 'UTC', c.filters, 0, 1)->>'total')::bigint, 0))
   FROM t4943fp_result r JOIN t4943fp_case c USING (id) WHERE c.tz = 'UTC')
  AND (SELECT bool_and((got->'kinds'->'events'->>'total')::bigint > 0 AND (got->'kinds'->'experiences'->>'total')::bigint > 0) FROM t4943fp_result),
  'P-3 selected totals and kind totals are unchanged items-based counts');

ROLLBACK;
