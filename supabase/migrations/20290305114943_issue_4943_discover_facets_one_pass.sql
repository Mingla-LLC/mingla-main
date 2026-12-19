-- Issue #4943 (step A2.2): Discover filter counts in one grouped pass.
--
-- discover_v2_facets_exact counted every Events and Experiences filter option
-- by re-running the whole Discover read (discover_v2_items) once per option,
-- twice: once with no filters ("is this option possible here?") and once with
-- the person's filters minus that option's own group. For Events that is up to
-- ~130 full reads per request (2 when + 26 party types + 16 vibes + 18 genres +
-- price options, x2). Measured on production: 3.7-4.3 s median off-peak, p95
-- 8-9.7 s, and it was among the first reads to time out under load.
--
-- This replaces only those two option loops (and the shared price group for
-- those two kinds) with one pass each:
--   * the event (or experience) candidates are read once, without the tag
--     filters, with each candidate's tags kept;
--   * each candidate's listed date is found once per distinct date window
--     needed (the default 120-day horizon, the person's window, tomorrow,
--     weekend) and priced once per (offering, date);
--   * every option count is then a grouped count over those rows, applying the
--     same rules discover_v2_items applies: tags OR within a group and AND
--     across groups (array overlap), the window picks the first listable /
--     bookable date, a price filter keeps rows whose price option is listed,
--     an experience is priced on its date with the collection gate.
-- The "possible" (no filters) and "current" (filters minus the option's own
-- group) counts, option order, group order, labels and the JSON shape are
-- unchanged. Kind totals, the selected total, Trips, Stays and Venues are
-- unchanged (they keep their existing reads). Same signature; grants are kept
-- by CREATE OR REPLACE.
--
-- MINGLA-INVARIANT: I-4943-FACETS-PARITY | issue #4943 | every Events and Experiences facet count from the one-pass discover_v2_facets_exact equals the per-option discover_v2_option_count answer (no-filter possible count and filters-minus-own-group count) for the same request.

CREATE OR REPLACE FUNCTION public.discover_v2_facets_exact(p_city_names text[], p_lat double precision, p_lng double precision, p_radius_km double precision, p_tz text, p_kind text, p_filters jsonb, p_currency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_kind text; v_page jsonb; v_kinds jsonb:='{}'::jsonb; v_selected bigint:=0;
  v_groups jsonb:='[]'::jsonb; v_options jsonb; v_option text; v_count bigint; v_possible bigint;
  v_base jsonb:=jsonb_build_object('_countryCode',p_filters->'_countryCode','_priceCatalog',COALESCE(p_filters->'_priceCatalog','{}'::jsonb));
  v_all_zero boolean:=true; v_stays_enabled boolean:=false; v_meta jsonb; v_edges jsonb; v_i integer;
  v_key text; v_group text; v_multi boolean; v_candidates text[];
  -- #4943 one-pass counts.
  v_counts jsonb:='{}'::jsonb;
  v_party text[]:=ARRAY['birthday-party','rooftop-party','club-night','house-party','warehouse-party','beach-party','pool-party','boat-party','themed-party','corporate-event','graduation-party','holiday-party','networking-event','rave','festival','exhibition','opening','talk','workshop','screening','class','kids-family','market','tour','performance','tasting']::text[];
  v_vibe text[]:=ARRAY['energetic','chill','intimate','wild','classy','casual','upscale','underground','mainstream','artsy','social','exclusive','laid-back','vibrant','retro','futuristic']::text[];
  v_music text[]:=ARRAY['electronic-edm','house','hiphop-rap','pop','rock','latin','afrobeats','afro-house','amapiano','gospel','rnb-soul','disco-funk','reggae-dancehall','indie','country','jazz','classical','mixed-variety']::text[];
  v_good_for text[]:=ARRAY['adventurous','first-date','romantic','group-fun']::text[];
  v_price_opts text[];
  v_w_base tstzrange; v_w_cur tstzrange; v_w_tom tstzrange; v_w_wkd tstzrange;
  v_f_pt text[]; v_f_vt text[]; v_f_mg text[]; v_f_gf text[]; v_f_price text[]; v_cur_price boolean;
  v_catalog jsonb:=COALESCE(p_filters->'_priceCatalog','{}'::jsonb);
BEGIN
  FOREACH v_kind IN ARRAY ARRAY['events','experiences','trips','stays']
      || CASE WHEN public.issue_4490_flag_on('VENUE_DISCOVER') THEN ARRAY['venues'] ELSE ARRAY[]::text[] END LOOP
    IF v_kind='venues' THEN
      -- #4490 W6 fix 1: a plain count (no card facts) for the Venues pill.
      SELECT count(*) INTO v_count FROM public.issue_4490_discover_venues_filtered(p_city_names,p_lat,p_lng,v_base);
    ELSE
    v_page:=public.discover_v2_items(v_kind,p_city_names,p_lat,p_lng,public.discover_v2_radius_km(v_kind),p_tz,v_base,0,1);
    v_count:=COALESCE((v_page->>'total')::bigint,0);
    END IF;
    v_kinds:=v_kinds||jsonb_build_object(v_kind,jsonb_build_object('total',v_count,'available',v_count>0));
    IF v_count>0 THEN v_all_zero:=false; END IF;
  END LOOP;
  IF p_kind='venues' THEN
    -- #4490 W6 fix 1: the selected Venues total is a plain count (validates the filter).
    SELECT jsonb_build_object('total',count(*),'facetOptions','{}'::jsonb) INTO v_page
    FROM public.issue_4490_discover_venues_filtered(p_city_names,p_lat,p_lng,p_filters);
  ELSE
  v_page:=public.discover_v2_items(p_kind,p_city_names,p_lat,p_lng,public.discover_v2_radius_km(p_kind),p_tz,p_filters,0,1);
  END IF;
  v_selected:=COALESCE((v_page->>'total')::bigint,0);
  v_meta:=COALESCE(v_page->'facetOptions','{}'::jsonb);

  IF p_kind IN ('events','experiences') THEN
    -- #4943: the windows and filters discover_v2_items would derive per option.
    -- v_base never carries 'when', 'price' or tags.
    v_w_base:=public.discover_v2_window('tm_horizon_120',p_tz,now());
    v_w_cur:=public.discover_v2_window(COALESCE(NULLIF(p_filters->>'when',''),'tm_horizon_120'),p_tz,now());
    v_w_tom:=public.discover_v2_window('tomorrow',p_tz,now());
    v_w_wkd:=public.discover_v2_window('weekend',p_tz,now());
    v_cur_price:=COALESCE(jsonb_array_length(COALESCE(p_filters->'price','[]'::jsonb)),0)>0;
    v_f_price:=ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_filters->'price','[]'::jsonb)));
    v_price_opts:=CASE WHEN p_kind='events' THEN ARRAY['free_rsvp','free_ticket'] ELSE ARRAY['free'] END;
    v_edges:=p_filters->'_priceCatalog'->p_kind->upper(p_currency);
    IF jsonb_typeof(v_edges)='array' THEN
      v_price_opts:=v_price_opts||ARRAY(SELECT 'band_'||g::text FROM generate_series(1,jsonb_array_length(v_edges)+1) g);
    END IF;
  END IF;

  IF p_kind='events' THEN
    v_f_pt:=ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_filters->'partyTypes','[]'::jsonb)));
    v_f_vt:=ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_filters->'vibeTags','[]'::jsonb)));
    v_f_mg:=ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_filters->'musicGenres','[]'::jsonb)));
    WITH base AS MATERIALIZED (
      -- One read of the event candidates, with no tag filter (tags are counted below).
      SELECT eb.ord rn,eb.row,(eb.row->>'id')::uuid event_id FROM public.discover_v2_event_base(
        p_city_names,now(),NULL,ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[],
        p_lng,p_lat,public.discover_v2_radius_km('events')) WITH ORDINALITY AS eb(row,ord)
    ), wins AS (
      SELECT DISTINCT w FROM unnest(ARRAY[v_w_base,v_w_cur,v_w_tom,v_w_wkd]) w
    ), dated AS MATERIALIZED (
      -- The listed date per window: the same walk discover_v2_items does.
      SELECT b.rn,b.row,b.event_id,occ.id date_id,wins.w win,
        (cardinality(v_f_pt)=0 OR (b.row->'party_types') ?| v_f_pt) ok_pt,
        (cardinality(v_f_vt)=0 OR (b.row->'vibe_tags') ?| v_f_vt) ok_vt,
        (cardinality(v_f_mg)=0 OR (b.row->'music_genres') ?| v_f_mg) ok_mg
      FROM base b CROSS JOIN wins
      JOIN LATERAL (
        SELECT walk.id FROM (
        SELECT ed.id,ed.start_at FROM public.event_dates ed
        WHERE ed.event_id=b.event_id AND ed.end_at>=now()
          AND ed.start_at>=lower(wins.w) AND ed.start_at<upper(wins.w)
        ORDER BY ed.start_at,ed.id OFFSET 0
        ) walk
        WHERE EXISTS (SELECT 1
            FROM public.issue_3281_explorer_date_listable_rows(b.event_id, walk.id))
        ORDER BY walk.start_at,walk.id LIMIT 1
      ) occ ON true
    ), priced AS MATERIALIZED (
      -- Priced once per (event, date), as discover_v2_items prices a card.
      SELECT d.event_id,d.date_id,public.discover_v2_price_option('events',d.event_type,d.currency,
          price.display_price_cents,COALESCE(price.price_min_cents=0,false),v_catalog) opt
      FROM (SELECT DISTINCT x.event_id,x.date_id,x.row->>'event_type' event_type,
              COALESCE(x.row->>'pricing_currency',x.row->>'currency') currency
            FROM dated x WHERE x.win=v_w_base OR x.win=v_w_cur OR v_cur_price) d
      CROSS JOIN LATERAL public.issue_3281_discover_card_prices(d.event_id, d.date_id, false, true) price
    ), cur AS (
      -- Rows that pass the person's price filter (or every row without one).
      SELECT d.* FROM dated d WHERE NOT v_cur_price
      UNION ALL
      SELECT d.* FROM dated d JOIN priced p ON p.event_id=d.event_id AND p.date_id=d.date_id
      WHERE v_cur_price AND p.opt=ANY(v_f_price)
    ), tag_cand AS (
      SELECT 'partyType' grp,'party_types' tag,o opt FROM unnest(v_party) o
      UNION ALL SELECT 'vibe','vibe_tags',o FROM unnest(v_vibe) o
      UNION ALL SELECT 'music','music_genres',o FROM unnest(v_music) o
    ), counted AS (
      SELECT 'base' sc,c.grp,c.opt,count(*) n FROM dated d JOIN tag_cand c ON (d.row->c.tag) ? c.opt
      WHERE d.win=v_w_base GROUP BY c.grp,c.opt
      UNION ALL
      SELECT 'cur',c.grp,c.opt,count(*) FROM cur d JOIN tag_cand c ON (d.row->c.tag) ? c.opt
      WHERE d.win=v_w_cur AND (c.grp='partyType' OR d.ok_pt) AND (c.grp='vibe' OR d.ok_vt) AND (c.grp='music' OR d.ok_mg)
      GROUP BY c.grp,c.opt
      UNION ALL
      SELECT 'base','when',w.opt,count(*) FROM dated d JOIN (VALUES ('tomorrow',v_w_tom),('weekend',v_w_wkd)) w(opt,rng) ON d.win=w.rng
      GROUP BY w.opt
      UNION ALL
      SELECT 'cur','when',w.opt,count(*) FROM cur d JOIN (VALUES ('tomorrow',v_w_tom),('weekend',v_w_wkd)) w(opt,rng) ON d.win=w.rng
      WHERE d.ok_pt AND d.ok_vt AND d.ok_mg GROUP BY w.opt
      UNION ALL
      SELECT 'base','price',p.opt,count(*) FROM dated d JOIN priced p ON p.event_id=d.event_id AND p.date_id=d.date_id
      WHERE d.win=v_w_base AND p.opt=ANY(v_price_opts) GROUP BY p.opt
      UNION ALL
      SELECT 'cur','price',p.opt,count(*) FROM dated d JOIN priced p ON p.event_id=d.event_id AND p.date_id=d.date_id
      WHERE d.win=v_w_cur AND d.ok_pt AND d.ok_vt AND d.ok_mg AND p.opt=ANY(v_price_opts) GROUP BY p.opt
    )
    SELECT COALESCE(jsonb_object_agg(sc||'|'||grp||'|'||opt,n),'{}'::jsonb) INTO v_counts FROM counted;

    FOR v_group,v_key,v_multi,v_candidates IN
      SELECT * FROM (VALUES
        ('when','when',false,ARRAY['tomorrow','weekend']::text[]),
        ('partyType','partyTypes',true,v_party),
        ('vibe','vibeTags',true,v_vibe),
        ('music','musicGenres',true,v_music)
      ) x(group_id,key_id,is_multi,candidates)
    LOOP
      v_options:='[]'::jsonb;
      FOREACH v_option IN ARRAY v_candidates LOOP
        v_possible:=COALESCE((v_counts->>('base|'||v_group||'|'||v_option))::bigint,0);
        IF v_possible>0 THEN
          v_count:=COALESCE((v_counts->>('cur|'||v_group||'|'||v_option))::bigint,0);
          v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',v_count));
        END IF;
      END LOOP;
      IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id',v_group,'multi',v_multi,'options',v_options)); END IF;
    END LOOP;
  ELSIF p_kind='experiences' THEN
    v_f_gf:=ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_filters->'goodFor','[]'::jsonb)));
    WITH pool AS MATERIALIZED (
      -- discover_v2_items' experience pool without the goodFor filter (counted below).
      SELECT e.id,e.brand_id,e.currency,e.experience_intents
      FROM public.events e JOIN public.brands b ON b.id=e.brand_id AND b.deleted_at IS NULL
      WHERE public.issue_4174_explorer_brand_visible(e.brand_id)
        AND e.event_type='experience' AND e.visibility='public' AND e.status='scheduled'
        AND e.published_at IS NOT NULL AND e.deleted_at IS NULL
        AND cardinality(e.experience_intents)>0
        AND NOT public.issue_1931_event_ordinary_read_blocked(e.id)
        AND (
          EXISTS (SELECT 1 FROM public.experience_stops s WHERE s.event_id=e.id AND s.lat IS NOT NULL AND s.lng IS NOT NULL
            AND 6371.0*2.0*asin(sqrt(power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)-p_lat)/2.0),2)+
              cos(radians(p_lat))*cos(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lat)))*power(sin(radians(public.issue_3281_stop_coordinate(s.address_visibility,s.lng)-p_lng)/2.0),2)))
              <= public.discover_v2_radius_km('experiences'))
          OR (SELECT s.city FROM public.experience_stops s WHERE s.event_id=e.id ORDER BY s.stop_order,s.id LIMIT 1)=ANY(p_city_names)
        )
    ), wins AS (
      SELECT DISTINCT w FROM unnest(ARRAY[v_w_base,v_w_cur,v_w_tom,v_w_wkd]) w
    ), rows_all AS MATERIALIZED (
      -- The bookable date per window, priced and gated as discover_v2_items does.
      SELECT x.id,x.experience_intents intents,wins.w win,
        (cardinality(v_f_gf)=0 OR x.experience_intents && v_f_gf) ok_gf,
        public.discover_v2_price_option('experiences','experience',x.currency,
          price.display_price_cents,price.has_free,v_catalog) opt
      FROM pool x CROSS JOIN wins
      JOIN LATERAL (
        SELECT walk.id FROM (
        SELECT ed.id,ed.start_at FROM public.event_dates ed
        WHERE ed.event_id=x.id AND ed.end_at>now() AND ed.cancelled_at IS NULL
          AND ed.start_at>=lower(wins.w) AND ed.start_at<upper(wins.w)
        ORDER BY ed.start_at,ed.id OFFSET 0
        ) walk
        WHERE EXISTS (SELECT 1
            FROM public.issue_3281_experience_date_bookable_ticket_types(x.id, walk.id))
        ORDER BY walk.start_at,walk.id LIMIT 1
      ) occ ON true
      CROSS JOIN LATERAL public.issue_3281_discover_card_prices(x.id, occ.id, true, true) price
      WHERE (price.display_price_cents IS NULL OR public.pg_brand_can_collect(x.brand_id))
    ), cur AS (
      SELECT r.* FROM rows_all r WHERE NOT v_cur_price OR r.opt=ANY(v_f_price)
    ), counted AS (
      SELECT 'base' sc,'goodFor' grp,o.opt,count(*) n FROM rows_all r JOIN unnest(v_good_for) o(opt) ON o.opt=ANY(r.intents)
      WHERE r.win=v_w_base GROUP BY o.opt
      UNION ALL
      SELECT 'cur','goodFor',o.opt,count(*) FROM cur r JOIN unnest(v_good_for) o(opt) ON o.opt=ANY(r.intents)
      WHERE r.win=v_w_cur GROUP BY o.opt
      UNION ALL
      SELECT 'base','when',w.opt,count(*) FROM rows_all r JOIN (VALUES ('tomorrow',v_w_tom),('weekend',v_w_wkd)) w(opt,rng) ON r.win=w.rng
      GROUP BY w.opt
      UNION ALL
      SELECT 'cur','when',w.opt,count(*) FROM cur r JOIN (VALUES ('tomorrow',v_w_tom),('weekend',v_w_wkd)) w(opt,rng) ON r.win=w.rng
      WHERE r.ok_gf GROUP BY w.opt
      UNION ALL
      SELECT 'base','price',r.opt,count(*) FROM rows_all r WHERE r.win=v_w_base AND r.opt=ANY(v_price_opts) GROUP BY r.opt
      UNION ALL
      SELECT 'cur','price',r.opt,count(*) FROM rows_all r WHERE r.win=v_w_cur AND r.ok_gf AND r.opt=ANY(v_price_opts) GROUP BY r.opt
    )
    SELECT COALESCE(jsonb_object_agg(sc||'|'||grp||'|'||opt,n),'{}'::jsonb) INTO v_counts FROM counted;

    FOR v_group,v_key,v_multi,v_candidates IN
      SELECT * FROM (VALUES
        ('when','when',false,ARRAY['tomorrow','weekend']::text[]),
        ('goodFor','goodFor',true,v_good_for)
      ) x(group_id,key_id,is_multi,candidates)
    LOOP
      v_options:='[]'::jsonb;
      FOREACH v_option IN ARRAY v_candidates LOOP
        v_possible:=COALESCE((v_counts->>('base|'||v_group||'|'||v_option))::bigint,0);
        IF v_possible>0 THEN
          v_count:=COALESCE((v_counts->>('cur|'||v_group||'|'||v_option))::bigint,0);
          v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',v_count));
        END IF;
      END LOOP;
      IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id',v_group,'multi',v_multi,'options',v_options)); END IF;
    END LOOP;
  ELSIF p_kind='trips' THEN
    FOR v_group,v_key IN SELECT * FROM (VALUES ('destination','destination'),('leavingFrom','leavingFrom')) x(group_id,key_id)
    LOOP
      v_options:='[]'::jsonb;
      FOR v_option IN SELECT value->>'id' FROM jsonb_array_elements(COALESCE(v_meta->v_group,'[]'::jsonb)) LOOP
        v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,v_key,v_option,false);
        IF v_possible>0 THEN
          v_count:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,v_key,v_option,false);
          v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'label',
            (SELECT value->>'label' FROM jsonb_array_elements(v_meta->v_group) WHERE value->>'id'=v_option LIMIT 1),'count',v_count));
        END IF;
      END LOOP;
      IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id',v_group,'multi',false,'options',v_options)); END IF;
    END LOOP;
    v_options:='[]'::jsonb;
    FOREACH v_option IN ARRAY ARRAY['this_month','next_month'] LOOP
      v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,'when',v_option,false);
      IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
        public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,'when',v_option,false))); END IF;
    END LOOP;
    IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','when','multi',false,'options',v_options)); END IF;
  ELSIF p_kind='venues' THEN
    -- #4490 Explorer W6a: one chip per venue type, listed only when the city has
    -- a bookable hosted venue of that type. venueTypes is the kind's only filter,
    -- so the count that keeps every other selection is the type's own count:
    -- one grouped read for every chip (fix round 1, W6-N6).
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.venue_type,'count',t.n)
             ORDER BY array_position(public.issue_4490_venue_type_chip_keys(),t.venue_type)),'[]'::jsonb)
      INTO v_options
    FROM (SELECT c.venue_type,count(*) n
          FROM public.issue_4490_discover_venues_filtered(p_city_names,p_lat,p_lng,v_base) c
          WHERE c.venue_type = ANY(public.issue_4490_venue_type_chip_keys())
          GROUP BY c.venue_type) t;
    IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','venueType','multi',true,'options',v_options)); END IF;
  ELSE
    v_options:='[]'::jsonb;
    FOREACH v_option IN ARRAY ARRAY['tonight','tomorrow','weekend'] LOOP
      v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,'checkIn',v_option,false);
      IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
        public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,'checkIn',v_option,false))); END IF;
    END LOOP;
    IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','checkIn','multi',false,'options',v_options)); END IF;
    v_options:='[]'::jsonb;
    FOREACH v_option IN ARRAY ARRAY['hotel','resort','guest_house','lodge','serviced_apartment','short_stay_apartment','other'] LOOP
      v_possible:=public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,v_base,'propertyKinds',v_option,true);
      IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
        public.discover_v2_option_count(p_city_names,p_lat,p_lng,p_tz,p_kind,p_filters,'propertyKinds',v_option,true))); END IF;
    END LOOP;
    IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','propertyKind','multi',true,'options',v_options)); END IF;
    v_options:='[]'::jsonb;
    FOR v_i IN 1..8 LOOP
      v_count:=COALESCE((public.discover_v2_items('stays',p_city_names,p_lat,p_lng,public.discover_v2_radius_km('stays'),p_tz,
        (p_filters-'guests')||jsonb_build_object('guests',v_i),0,1)->>'total')::bigint,0);
      v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_i::text,'count',v_count));
    END LOOP;
    v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','guests','multi',false,'options',v_options));
  END IF;

  IF p_kind IN ('events','experiences') THEN
    -- #4943: the price group reads the one-pass counts, in the same option order
    -- (free options, then band_1..band_n+1 from the catalog edges).
    v_options:='[]'::jsonb;
    FOREACH v_option IN ARRAY v_price_opts LOOP
      v_possible:=COALESCE((v_counts->>('base|price|'||v_option))::bigint,0);
      IF v_possible>0 THEN v_options:=v_options||jsonb_build_array(jsonb_build_object('id',v_option,'count',
        COALESCE((v_counts->>('cur|price|'||v_option))::bigint,0))); END IF;
    END LOOP;
    IF jsonb_array_length(v_options)>0 THEN v_groups:=v_groups||jsonb_build_array(jsonb_build_object('id','price','multi',true,'options',v_options)); END IF;
  END IF;

  SELECT COALESCE(is_enabled,false) INTO v_stays_enabled FROM public.feature_flags WHERE flag_key='STAY_PUBLIC_PAGES';
  RETURN jsonb_build_object(
    'cityKey',public.discover_v2_city_key(p_city_names[1],p_filters->>'_countryCode',p_lat,p_lng),
    'kinds',v_kinds,'selected',jsonb_build_object('kind',p_kind,'total',v_selected,'minglaTotal',v_selected),
    'groups',v_groups,'nearestCity',CASE WHEN v_all_zero THEN public.discover_v2_nearest_city(p_lat,p_lng) ELSE NULL END,
    'stays',jsonb_build_object('enabled',v_stays_enabled));
END;
$function$;

-- Grants stated explicitly (unchanged in production): only the server calls this reader.
REVOKE ALL ON FUNCTION public.discover_v2_facets_exact(text[], double precision, double precision, double precision, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discover_v2_facets_exact(text[], double precision, double precision, double precision, text, text, jsonb, text) TO service_role;
