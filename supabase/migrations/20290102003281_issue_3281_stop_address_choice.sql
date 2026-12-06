-- =====================================================================================
-- Issue #3281 3d — each experience stop's address is shown, shared after booking, or
-- sent by the host ("I'll send it").
--
-- Until now one theme-level rule (issue_2489_address_withheld) decided for every stop
-- of an experience. This file gives every stop its own setting and points every
-- experience-stop reader and writer at it:
--
--   experience_stops.address_visibility
--     'public'         anyone sees the street and the map pin
--     'after_booking'  the default: the place name and area before booking, the
--                      street and pin after booking
--     'host_sends'     the place name and area; the host sends each booking a meeting
--                      point (20290102013281)
--
-- Every existing stop becomes 'after_booking' (today's rule for every experience whose
-- address is hidden), and the stops of an experience whose address is visible today
-- become 'public', so nothing a guest sees changes.
--
-- Readers patched in place from their live bodies by exact, counted substitutions (the
-- #4174 / #4420 pattern; CREATE OR REPLACE keeps each ACL): pg_public_experience_by_slug,
-- pg_brand_experiences_for_place, pg_eligible_experiences_for_deck, links_page_week,
-- discover_v2_items, discover_v2_city_context, discover_v2_nearest_city,
-- public_search_source_facts, business_event_notice_snapshot,
-- issue_1973_agent_experience_payload and (one insertion) biz_publish_experience.
-- Re-emitted whole: issue_4420_experience_venue_line, issue_4420_stored_venue_text,
-- issue_3281_apply_experience_r3_settings, issue_1973_current_experience_payload.
--
-- Source bodies (latest definitions on main; each is pinned by its md5 below):
--   pg_public_experience_by_slug        20281202143281_issue_3281_add_on_readers_and_rsvp
--   pg_brand_experiences_for_place      20280719004420 (+ 20280722004420 helpers)
--   pg_eligible_experiences_for_deck    20280723004420
--   links_page_week                     20280722004420 (patched)
--   discover_v2_items / _city_context / _nearest_city   20281203464490
--   public_search_source_facts          20280722004420 (patched)
--   issue_4420_experience_venue_line    20280719004420
--   issue_4420_stored_venue_text        20280722004420
--   issue_3281_apply_experience_r3_settings  20281203034490
--   biz_publish_experience              20281228023281_issue_3281_experience_publish_area_line
--   business_event_notice_snapshot      20280724004420 (patched)
--   issue_1973_current_experience_payload    20271123003281 (patched by 20280806003645)
--   issue_1973_agent_experience_payload      20271123003281
--
-- Static SQL only. A drifted body or a count mismatch aborts with PT409.
--
-- ORDERING: strictly greater than 20290101134743 (the newest prefix on origin/main and
-- in every sibling worktree when this file was created).
-- =====================================================================================

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── Drift guard (fail closed) ─────────────────────────────────────────────────────────
DO $drift$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pg_public_experience_by_slug(text,text)', '8c1332d5ef785c1d50550ac07f86c2ee'),
    ('public.pg_brand_experiences_for_place(uuid)', '9ec0e6da8f2f12ae92ef7b3ec4efd19c'),
    ('public.pg_eligible_experiences_for_deck(double precision,double precision,double precision,text[],timestamp with time zone,uuid[],integer)', 'e3b6ff105e92b75aca29ebf65a9f3213'),
    ('public.links_page_week()', 'de1bfe96ea4095482291d8922d2ce4ff'),
    ('public.discover_v2_items(text,text[],double precision,double precision,double precision,text,jsonb,integer,integer)', '5e793484df7077f4fd74f550e2a741b1'),
    ('public.discover_v2_city_context(text[],double precision,double precision,double precision,text)', 'c25926bbc3323ba1dd6fbbbed9b8f57b'),
    ('public.discover_v2_nearest_city(double precision,double precision)', '02e0671cde47c283e0d3386bf97804ef'),
    ('public.public_search_source_facts(text,text)', '28c0be88bce4d08b66cf8ed7bc68b3fd'),
    ('public.issue_4420_experience_venue_line(uuid,jsonb)', 'def7e0d07d611929acca3c7d701fb011'),
    ('public.issue_4420_stored_venue_text(jsonb,jsonb)', '6099763ddac914daf795e7fc58ecdd28'),
    ('public.issue_3281_apply_experience_r3_settings(uuid,jsonb)', '86293fd9294be1c7548a6c2a9483e098'),
    ('public.biz_publish_experience(uuid,jsonb,boolean)', 'ff163a01ef88402f82216de263eff33f'),
    ('public.business_event_notice_snapshot(uuid)', '37a0940b0272e68b651d85b502d247d5'),
    ('public.issue_1973_current_experience_payload(uuid)', '3cb30e9e66e875677030474191381c35'),
    ('public.issue_1973_agent_experience_payload(jsonb)', '9fe9a47450dd677ba4c474091b068eb0')
  ) v(sig, expected_md5) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue_3281_drift: % expected %, got %', r.sig, r.expected_md5, v_actual
        USING ERRCODE = 'PT409';
    END IF;
  END LOOP;
END;
$drift$;

-- ── 1. The setting ────────────────────────────────────────────────────────────────────
ALTER TABLE public.experience_stops
  ADD COLUMN IF NOT EXISTS address_visibility text NOT NULL DEFAULT 'after_booking';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.experience_stops'::regclass
       AND conname = 'experience_stops_address_visibility_check'
  ) THEN
    ALTER TABLE public.experience_stops
      ADD CONSTRAINT experience_stops_address_visibility_check
      CHECK (address_visibility IN ('public', 'after_booking', 'host_sends'));
  END IF;
END;
$check$;

COMMENT ON COLUMN public.experience_stops.address_visibility IS
  '#3281 3d: who sees this stop''s street and map pin. public = everyone; '
  'after_booking (default) = guests who booked; host_sends = nobody, the host sends each '
  'booking a meeting point (experience_meeting_points).';

-- ── 2. Existing stops keep what guests see today ──────────────────────────────────────
DO $legacy$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.experience_stops s
     SET address_visibility = 'public'
    FROM public.events e
   WHERE e.id = s.event_id
     AND NOT public.issue_2489_address_withheld(e.theme)
     AND s.address_visibility = 'after_booking'
     AND s.created_at < pg_catalog.transaction_timestamp();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RAISE NOTICE '#3281 3d: % stop(s) of experiences with a visible address set to public', v_count;
END;
$legacy$;

-- ── 3. The per-stop rule (one owner) ──────────────────────────────────────────────────
-- Unknown or NULL is withheld (fail closed).
CREATE OR REPLACE FUNCTION public.issue_3281_stop_address_withheld(p_visibility text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT p_visibility IS DISTINCT FROM 'public'
$function$;

CREATE OR REPLACE FUNCTION public.issue_3281_stop_street(p_visibility text, p_address text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN public.issue_3281_stop_address_withheld(p_visibility) THEN NULL ELSE p_address END
$function$;

-- One decimal (about 11 km) while withheld: the #4420 coarse point.
CREATE OR REPLACE FUNCTION public.issue_3281_stop_coordinate(p_visibility text, p_value double precision)
 RETURNS double precision
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_value IS NULL THEN NULL
    WHEN public.issue_3281_stop_address_withheld(p_visibility)
      THEN pg_catalog.round(p_value::numeric, 1)::double precision
    ELSE p_value
  END
$function$;

CREATE OR REPLACE FUNCTION public.issue_3281_stop_place_id(p_visibility text, p_place_id text, p_stop_id uuid)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN public.issue_3281_stop_address_withheld(p_visibility) THEN p_stop_id::text
    ELSE COALESCE(p_place_id, p_stop_id::text)
  END
$function$;

-- The #4420 area line ("Lekki, NG"): city, else region, then the country code; NULL
-- when the stop has neither city nor region (never invented).
CREATE OR REPLACE FUNCTION public.issue_3281_stop_area_line(p_city text, p_region text, p_country_code text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
           WHEN area.place IS NULL THEN NULL
           ELSE pg_catalog.concat_ws(', ', area.place, area.country)
         END
    FROM (
      SELECT COALESCE(NULLIF(pg_catalog.btrim(p_city), ''), NULLIF(pg_catalog.btrim(p_region), '')) AS place,
             NULLIF(pg_catalog.upper(pg_catalog.btrim(p_country_code)), '') AS country
    ) area
$function$;

COMMENT ON FUNCTION public.issue_3281_stop_address_withheld(text) IS
  '#3281 3d: true unless the stop''s address_visibility is public (unknown is withheld).';
COMMENT ON FUNCTION public.issue_3281_stop_street(text, text) IS
  '#3281 3d: a stop street for a public reader: NULL unless the stop is public.';
COMMENT ON FUNCTION public.issue_3281_stop_coordinate(text, double precision) IS
  '#3281 3d: a stop coordinate for a public reader: one decimal unless the stop is public.';
COMMENT ON FUNCTION public.issue_3281_stop_place_id(text, text, uuid) IS
  '#3281 3d: a stop place id for a public reader: the stop''s own id unless the stop is public.';
COMMENT ON FUNCTION public.issue_3281_stop_area_line(text, text, text) IS
  '#3281 3d: the stop''s area line (city or region, country code), or NULL.';

REVOKE ALL ON FUNCTION public.issue_3281_stop_address_withheld(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_stop_street(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_stop_coordinate(text, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_stop_place_id(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_stop_area_line(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_stop_address_withheld(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3281_stop_street(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3281_stop_coordinate(text, double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3281_stop_place_id(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3281_stop_area_line(text, text, text) TO service_role;

-- ── 4. The venue line and the stored venue_text follow the first stop's own setting ───
-- Same signatures (callers unchanged). venue_line: the first stop by stop_order; public
-- returns its street (else the stored venue_text), otherwise its area line or NULL.
CREATE OR REPLACE FUNCTION public.issue_4420_experience_venue_line(p_event_id uuid, p_theme jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN first_stop.event_id IS NULL THEN NULL
    WHEN NOT public.issue_3281_stop_address_withheld(first_stop.address_visibility)
      THEN COALESCE(NULLIF(first_stop.address, ''),
                    NULLIF(p_theme #>> '{experience_meta,venue_text}', ''))
    ELSE public.issue_3281_stop_area_line(first_stop.city, first_stop.region, first_stop.country_code)
  END
    FROM (SELECT 1) AS one
    LEFT JOIN LATERAL (
      SELECT s.event_id, s.address_visibility, s.address, s.city, s.region, s.country_code
        FROM public.experience_stops s
       WHERE s.event_id = p_event_id
       ORDER BY s.stop_order ASC
       LIMIT 1
    ) AS first_stop ON true
$function$;

-- The value a writer stores from the first stop of its save payload. A stop object
-- without address_visibility is withheld, so an old client never stores a street;
-- issue_3281_apply_experience_r3_settings then re-derives it from the saved stops.
CREATE OR REPLACE FUNCTION public.issue_4420_stored_venue_text(p_theme jsonb, p_stop jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN public.issue_3281_stop_address_withheld(
           COALESCE(p_stop->>'address_visibility', p_stop->>'addressVisibility'))
      THEN COALESCE(public.issue_3281_stop_area_line(
                      p_stop->>'city', p_stop->>'region', p_stop->>'country_code'), '')
    ELSE COALESCE(NULLIF(p_stop->>'address', ''), '')
  END
$function$;

COMMENT ON FUNCTION public.issue_4420_experience_venue_line(uuid, jsonb) IS
  '#4420, #3281 3d: an experience''s public venue line from its first stop: the street when '
  'that stop is public, else its area line (city, country) or NULL.';
COMMENT ON FUNCTION public.issue_4420_stored_venue_text(jsonb, jsonb) IS
  '#4420, #3281 3d: theme.experience_meta.venue_text from the first payload stop: its street '
  'only when it says address_visibility public; otherwise the area line ('''' when none).';

-- ── 5. Direct table reads ─────────────────────────────────────────────────────────────
-- The brand team (read rank): every row. Owner rights so the check reads the event and
-- the team without the caller's row policies.
CREATE OR REPLACE FUNCTION public.issue_3281_caller_is_stop_team(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.events e
       WHERE e.id = p_event_id
         AND e.deleted_at IS NULL
         AND public.biz_is_brand_member_for_read(e.brand_id, auth.uid())
    )
$function$;

COMMENT ON FUNCTION public.issue_3281_caller_is_stop_team(uuid) IS
  '#3281 3d: true when the signed-in caller reads the experience''s brand (team read rank). '
  'The experience_stops team read policy.';

REVOKE ALL ON FUNCTION public.issue_3281_caller_is_stop_team(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_caller_is_stop_team(uuid) TO authenticated, service_role;

-- A guest who booked this experience: the buyer of a paid (or partly refunded) order that
-- is not cancelled, a holder of a valid or used ticket on such an order, or a live #4473
-- shared holder of one. A cancelled order reads nothing more, even while it still says
-- paid (the no-refund cancellation keeps payment_status). Owner rights so the check
-- reads orders and tickets without the caller's row policies.
CREATE OR REPLACE FUNCTION public.issue_3281_caller_booked_experience(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.events e
       WHERE e.id = p_event_id
         AND e.deleted_at IS NULL
         AND (
           EXISTS (
             SELECT 1 FROM public.orders o
              WHERE o.event_id = e.id
                AND o.buyer_user_id = auth.uid()
                AND o.payment_status IN ('paid', 'partial_refund')
                AND o.cancelled_at IS NULL)
           OR EXISTS (
             SELECT 1 FROM public.tickets t
               JOIN public.orders o ON o.id = t.order_id
              WHERE t.event_id = e.id
                -- Whole-row JSON as in issue_4420_caller_reads_exact_stops (keeps the
                -- filtered pre-#1931 replay buildable).
                AND to_jsonb(t)->>'holder_user_id' = auth.uid()::text
                AND t.status IN ('valid', 'used')
                AND o.cancelled_at IS NULL)
           OR EXISTS (
             SELECT 1 FROM public.purchase_shared_holders s
               JOIN public.orders o ON o.id = s.source_id
              WHERE s.user_id = auth.uid() AND s.kind = 'order'
                AND s.revoked_at IS NULL AND o.event_id = e.id
                AND o.payment_status IN ('paid', 'partial_refund')
                AND o.cancelled_at IS NULL
                AND public.issue_4473_holder_proves('order', o.id, auth.uid()))
         )
    )
$function$;

COMMENT ON FUNCTION public.issue_3281_caller_booked_experience(uuid) IS
  '#3281 3d: true when the signed-in caller booked this experience (an active, not '
  'cancelled order: buyer, valid/used ticket holder or live #4473 shared holder). The '
  'experience_stops booked read policy.';
REVOKE ALL ON FUNCTION public.issue_3281_caller_booked_experience(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_caller_booked_experience(uuid) TO authenticated, service_role;

ALTER POLICY experience_stops_select_public ON public.experience_stops
  USING (
    -- #3281 3d: only a stop whose own setting is public is read directly.
    experience_stops.address_visibility = 'public'
    AND EXISTS (
      SELECT 1
        FROM public.events e
       WHERE e.id = experience_stops.event_id
         AND e.deleted_at IS NULL
         AND e.event_type = 'experience'
         AND e.published_at IS NOT NULL
         AND e.visibility = 'public'));

DROP POLICY IF EXISTS experience_stops_select_team_or_booked ON public.experience_stops;
DROP POLICY IF EXISTS experience_stops_select_team ON public.experience_stops;
DROP POLICY IF EXISTS experience_stops_select_booked ON public.experience_stops;

CREATE POLICY experience_stops_select_team ON public.experience_stops
  FOR SELECT TO authenticated
  USING (public.issue_3281_caller_is_stop_team(event_id));

CREATE POLICY experience_stops_select_booked ON public.experience_stops
  FOR SELECT TO authenticated
  USING (address_visibility <> 'host_sends'
         AND public.issue_3281_caller_booked_experience(event_id));

COMMENT ON POLICY experience_stops_select_public ON public.experience_stops IS
  '#3281 3d: public read of a published public experience''s stops whose own setting is '
  'public. Other stops reach the public only through the gated readers.';
COMMENT ON POLICY experience_stops_select_team ON public.experience_stops IS
  '#3281 3d: the brand team reads every stop.';
COMMENT ON POLICY experience_stops_select_booked ON public.experience_stops IS
  '#3281 3d: guests who booked read every stop except one the host sends a meeting point for '
  '(they read that meeting point instead).';

-- ── Exact, counted in-place rewrites of live definitions ──────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.issue_3281_3d_patch(
  p_signature text,
  p_old text,
  p_new text,
  p_expected integer
) RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  v_def text;
  v_old_count integer;
BEGIN
  v_def := pg_get_functiondef(p_signature::regprocedure);
  v_old_count := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_old_count <> p_expected THEN
    RAISE EXCEPTION 'issue_3281_shape_mismatch: % expected % match(es), found %',
      p_signature, p_expected, v_old_count USING ERRCODE = 'PT409';
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$function$;

-- 6. pg_public_experience_by_slug: each stop follows its own setting and says it.
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_public_experience_by_slug(text,text)',
  $old$          'address', CASE WHEN ex.hide_address THEN NULL ELSE NULLIF(s.address, '') END,$old$,
  $new$          -- #3281 3d: the street and pin follow the stop's own setting.
          'address', public.issue_3281_stop_street(s.address_visibility, NULLIF(s.address, '')),$new$,
  1);
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_public_experience_by_slug(text,text)',
  $old$          'lat', CASE WHEN ex.hide_address THEN NULL ELSE s.lat END,
          'lng', CASE WHEN ex.hide_address THEN NULL ELSE s.lng END,$old$,
  $new$          'lat', CASE WHEN public.issue_3281_stop_address_withheld(s.address_visibility) THEN NULL ELSE s.lat END,
          'lng', CASE WHEN public.issue_3281_stop_address_withheld(s.address_visibility) THEN NULL ELSE s.lng END,$new$,
  1);
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_public_experience_by_slug(text,text)',
  $old$          'imageUrls', COALESCE(to_json(s.image_urls), '[]'::json)
        ) ORDER BY s.stop_order ASC)$old$,
  $new$          'imageUrls', COALESCE(to_json(s.image_urls), '[]'::json),
          -- #3281 3d: the stop's setting and its area line ("Lekki, NG").
          'addressVisibility', s.address_visibility,
          'areaLine', public.issue_3281_stop_area_line(s.city, s.region, s.country_code)
        ) ORDER BY s.stop_order ASC)$new$,
  1);

-- 7. pg_brand_experiences_for_place: the four withheld checks read the stop.
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_brand_experiences_for_place(uuid)',
  $old$public.issue_2489_address_withheld(e.theme)$old$,
  $new$public.issue_3281_stop_address_withheld(s.address_visibility)$new$,
  4);
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_brand_experiences_for_place(uuid)',
  $old$          'stop_order',     s.stop_order,$old$,
  $new$          'stop_order',     s.stop_order,
          'address_visibility', s.address_visibility,$new$,
  1);

-- 8. pg_eligible_experiences_for_deck: radius, street, place id and point per stop.
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_eligible_experiences_for_deck(double precision,double precision,double precision,text[],timestamp with time zone,uuid[],integer)',
  $old$          SELECT public.issue_4420_stop_coordinate(e.theme, s.lat) AS lat,
                 public.issue_4420_stop_coordinate(e.theme, s.lng) AS lng$old$,
  $new$          SELECT public.issue_3281_stop_coordinate(s.address_visibility, s.lat) AS lat,
                 public.issue_3281_stop_coordinate(s.address_visibility, s.lng) AS lng$new$,
  1);
SELECT pg_temp.issue_3281_3d_patch(
  'public.pg_eligible_experiences_for_deck(double precision,double precision,double precision,text[],timestamp with time zone,uuid[],integer)',
  $old$          'stop_order',   s.stop_order,
          -- #4420: a hidden address returns no street, no map place id and a
          -- coarse point (the same rule as the other public experience readers).
          'place_id',     public.issue_4420_stop_place_id(we.theme, s.place_id, s.id),
          'place_name',   s.place_name,
          'address',      public.issue_4420_stop_street(we.theme, s.address),
          'image_urls',   to_jsonb(s.image_urls),
          'ai_description', s.ai_description,
          'lat',          public.issue_4420_stop_coordinate(we.theme, s.lat),
          'lng',          public.issue_4420_stop_coordinate(we.theme, s.lng),$old$,
  $new$          'stop_order',   s.stop_order,
          -- #3281 3d: a stop that is not public returns no street, no map place id
          -- and a coarse point; each stop says its own setting.
          'address_visibility', s.address_visibility,
          'place_id',     public.issue_3281_stop_place_id(s.address_visibility, s.place_id, s.id),
          'place_name',   s.place_name,
          'address',      public.issue_3281_stop_street(s.address_visibility, s.address),
          'image_urls',   to_jsonb(s.image_urls),
          'ai_description', s.ai_description,
          'lat',          public.issue_3281_stop_coordinate(s.address_visibility, s.lat),
          'lng',          public.issue_3281_stop_coordinate(s.address_visibility, s.lng),$new$,
  1);

-- 9. links_page_week: the first stop's point follows that stop's setting.
SELECT pg_temp.issue_3281_3d_patch(
  'public.links_page_week()',
  $old$      SELECT s.lat, s.lng FROM public.experience_stops s$old$,
  $new$      SELECT s.lat, s.lng, s.address_visibility FROM public.experience_stops s$new$,
  1);
SELECT pg_temp.issue_3281_3d_patch(
  'public.links_page_week()',
  $old$      public.issue_4420_stop_coordinate(e.theme, stop_point.lat),
      public.issue_4420_stop_coordinate(e.theme, stop_point.lng),$old$,
  $new$      public.issue_3281_stop_coordinate(stop_point.address_visibility, stop_point.lat),
      public.issue_3281_stop_coordinate(stop_point.address_visibility, stop_point.lng),$new$,
  1);

-- 10. Discover v2: every experience-stop point is measured per stop (event branches,
--     which measure an event's own location, are untouched).
SELECT pg_temp.issue_3281_3d_patch(
  'public.discover_v2_items(text,text[],double precision,double precision,double precision,text,jsonb,integer,integer)',
  $old$public.issue_4420_stop_coordinate(e.theme,s.lat)$old$,
  $new$public.issue_3281_stop_coordinate(s.address_visibility,s.lat)$new$,
  2);
SELECT pg_temp.issue_3281_3d_patch(
  'public.discover_v2_items(text,text[],double precision,double precision,double precision,text,jsonb,integer,integer)',
  $old$public.issue_4420_stop_coordinate(e.theme,s.lng)$old$,
  $new$public.issue_3281_stop_coordinate(s.address_visibility,s.lng)$new$,
  1);
SELECT pg_temp.issue_3281_3d_patch(
  'public.discover_v2_city_context(text[],double precision,double precision,double precision,text)',
  $old$public.issue_4420_stop_coordinate(e.theme,s.lat)$old$,
  $new$public.issue_3281_stop_coordinate(s.address_visibility,s.lat)$new$,
  4);
SELECT pg_temp.issue_3281_3d_patch(
  'public.discover_v2_city_context(text[],double precision,double precision,double precision,text)',
  $old$public.issue_4420_stop_coordinate(e.theme,s.lng)$old$,
  $new$public.issue_3281_stop_coordinate(s.address_visibility,s.lng)$new$,
  2);
SELECT pg_temp.issue_3281_3d_patch(
  'public.discover_v2_nearest_city(double precision,double precision)',
  $old$public.issue_4420_stop_coordinate(e.theme,s.lat),public.issue_4420_stop_coordinate(e.theme,s.lng)$old$,
  $new$public.issue_3281_stop_coordinate(s.address_visibility,s.lat),public.issue_3281_stop_coordinate(s.address_visibility,s.lng)$new$,
  1);

-- 11. public_search_source_facts: the experience venue is the venue line (which follows
--     the first stop), else the first stop's name, or its street only when it is public.
SELECT pg_temp.issue_3281_3d_patch(
  'public.public_search_source_facts(text,text)',
  $old$          CASE WHEN public.issue_2489_address_withheld(e.theme)
            THEN public.issue_4420_experience_venue_line(e.id, e.theme)
            ELSE NULLIF(e.theme #>> '{experience_meta,venue_text}','') END,
          (SELECT CASE WHEN public.issue_2489_address_withheld(e.theme) THEN s.place_name ELSE COALESCE(NULLIF(s.address,''),s.place_name) END$old$,
  $new$          public.issue_4420_experience_venue_line(e.id, e.theme),
          (SELECT CASE WHEN public.issue_3281_stop_address_withheld(s.address_visibility) THEN s.place_name ELSE COALESCE(NULLIF(s.address,''),s.place_name) END$new$,
  1);

-- 12. Guest change notices (#3827): moving a stop into or out of "I'll send it" is a
--     material change for booked guests. Legacy fingerprints are unchanged (no stop was
--     host_sends before this file).
SELECT pg_temp.issue_3281_3d_patch(
  'public.business_event_notice_snapshot(uuid)',
  $old$               || '|' || COALESCE(round(s.lng::numeric, 5)::text, ''),$old$,
  $new$               || '|' || COALESCE(round(s.lng::numeric, 5)::text, '')
               || CASE WHEN s.address_visibility = 'host_sends' THEN '|host_sends' ELSE '' END,$new$,
  1);

-- 13. Ari create payload: a stop carries the setting it was given (validated by the r3
--     helper); absent, the stop takes the column default.
SELECT pg_temp.issue_3281_3d_patch(
  'public.issue_1973_agent_experience_payload(jsonb)',
  $old$        'price_cents',v_price,
        'image_urls',$old$,
  $new$        'price_cents',v_price,
        'address_visibility',COALESCE(v_stop->'address_visibility',v_stop->'addressVisibility'),
        'image_urls',$new$,
  1);

-- 14. biz_publish_experience replaces a draft's stops: remember each stop's setting
--     first, so a payload without the key keeps it (read by the r3 helper below).
SELECT pg_temp.issue_3281_3d_patch(
  'public.biz_publish_experience(uuid,jsonb,boolean)',
  $old$  DELETE FROM public.experience_stops WHERE event_id = p_event_id;$old$,
  $new$  PERFORM public.issue_3281_remember_stop_visibility(p_event_id);
  DELETE FROM public.experience_stops WHERE event_id = p_event_id;$new$,
  1);

-- ── 15. Writers ───────────────────────────────────────────────────────────────────────
-- Transaction-local memory of an experience's stops as they were before a writer
-- changed them: each stop's id, map place id, street and setting, stamped with the
-- statement that took it. Taken just before biz_publish_experience deletes and
-- re-inserts the stops, and by the trigger below just before any writer first changes,
-- adds or removes a stop of the experience. Read and cleared by the r3 helper, which
-- carries a setting by the stop's identity, never by its position.
-- Within one statement and one experience the memory only grows: a stop already
-- remembered is never replaced (a writer that changes the same row twice would
-- otherwise remember it with the street it has by then and its old setting), and a stop
-- this statement inserted ('ins') is never remembered at all.
CREATE OR REPLACE FUNCTION public.issue_3281_remember_stop_visibility(p_event_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE
 SET search_path TO ''
AS $function$
DECLARE
  v_prev jsonb;
  v_kept jsonb := '[]'::jsonb;
  v_ins jsonb := '[]'::jsonb;
BEGIN
  v_prev := NULLIF(pg_catalog.current_setting('mingla.issue_3281_prev_stop_visibility', true), '')::jsonb;
  IF v_prev IS NOT NULL
     AND v_prev->>'event_id' = p_event_id::text
     AND (v_prev->>'stamp')::timestamptz = pg_catalog.statement_timestamp()
     AND pg_catalog.jsonb_typeof(v_prev->'stops') = 'array' THEN
    v_kept := v_prev->'stops';
    IF pg_catalog.jsonb_typeof(v_prev->'ins') = 'array' THEN
      v_ins := v_prev->'ins';
    END IF;
  END IF;

  PERFORM pg_catalog.set_config(
    'mingla.issue_3281_prev_stop_visibility',
    pg_catalog.jsonb_build_object(
      'event_id', p_event_id,
      'stamp', pg_catalog.statement_timestamp(),
      'ins', v_ins,
      'stops', v_kept || COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'id', s.id,
                 'p', COALESCE(s.place_id, ''),
                 'a', COALESCE(s.address, ''),
                 'v', s.address_visibility) ORDER BY s.stop_order)
          FROM public.experience_stops s
         WHERE s.event_id = p_event_id
           AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_kept) k
                            WHERE k->>'id' = s.id::text)
           AND NOT (v_ins @> pg_catalog.jsonb_build_array(s.id::text))), '[]'::jsonb))::text,
    true);
END
$function$;

COMMENT ON FUNCTION public.issue_3281_remember_stop_visibility(uuid) IS
  '#3281 3d: remembers an experience''s stops (id, map place id, street, setting) for the '
  'rest of the statement, so a writer that rewrites or replaces them keeps each setting '
  'with its stop (read by issue_3281_apply_experience_r3_settings). Within one statement '
  'it only adds stops not yet remembered; it never replaces one.';
REVOKE ALL ON FUNCTION public.issue_3281_remember_stop_visibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_remember_stop_visibility(uuid) TO service_role;

-- The first change to an experience's stops in a statement remembers them all first
-- (biz_update_live_experience rewrites stops in place by position; biz_create_experience
-- and biz_publish_experience insert them). Later changes in the same statement only add
-- a stop that is not remembered yet, and a row this statement inserts is marked so it
-- is never remembered as if it had been there before.
CREATE OR REPLACE FUNCTION public.issue_3281_stop_identity_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event uuid;
  v_prev jsonb;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NOT (OLD.place_id IS DISTINCT FROM NEW.place_id
              OR OLD.address IS DISTINCT FROM NEW.address) THEN
    RETURN NEW;
  END IF;
  v_event := CASE WHEN TG_OP = 'DELETE' THEN OLD.event_id ELSE NEW.event_id END;
  v_prev := NULLIF(pg_catalog.current_setting('mingla.issue_3281_prev_stop_visibility', true), '')::jsonb;
  -- Remember (or add to the memory) unless this statement already remembered this
  -- experience and the row being changed or removed is in it, as it was or as it was
  -- inserted by this statement. Never replaces a remembered stop.
  IF v_prev IS NULL
     OR v_prev->>'event_id' IS DISTINCT FROM v_event::text
     OR (v_prev->>'stamp')::timestamptz IS DISTINCT FROM pg_catalog.statement_timestamp()
     OR (TG_OP <> 'INSERT'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_prev->'stops') e
                          WHERE e->>'id' = OLD.id::text)
         AND NOT (COALESCE(v_prev->'ins', '[]'::jsonb) @> jsonb_build_array(OLD.id::text))) THEN
    PERFORM public.issue_3281_remember_stop_visibility(v_event);
  END IF;
  IF TG_OP = 'INSERT' THEN
    v_prev := current_setting('mingla.issue_3281_prev_stop_visibility', true)::jsonb;
    PERFORM set_config('mingla.issue_3281_prev_stop_visibility',
      jsonb_set(v_prev, '{ins}', COALESCE(v_prev->'ins', '[]'::jsonb) || jsonb_build_array(NEW.id::text))::text,
      true);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_stop_identity_snapshot() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_3281_stop_identity_snapshot ON public.experience_stops;
CREATE TRIGGER issue_3281_stop_identity_snapshot
  BEFORE INSERT OR DELETE OR UPDATE OF place_id, address ON public.experience_stops
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_3281_stop_identity_snapshot();

-- The stored theme.experience_meta.venue_text always equals what the persisted stops say
-- (one owner: the stops). No-op when it already does.
CREATE OR REPLACE FUNCTION public.issue_3281_restore_experience_venue_text(p_event_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.events e
     SET theme = pg_catalog.jsonb_set(
           e.theme,
           '{experience_meta,venue_text}',
           pg_catalog.to_jsonb(COALESCE(public.issue_4420_experience_venue_line(e.id, e.theme), '')),
           true)
   WHERE e.id = p_event_id
     AND e.event_type = 'experience'
     AND pg_catalog.jsonb_typeof(e.theme -> 'experience_meta') = 'object'
     AND (e.theme #>> '{experience_meta,venue_text}')
         IS DISTINCT FROM COALESCE(public.issue_4420_experience_venue_line(e.id, e.theme), '');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END
$function$;

COMMENT ON FUNCTION public.issue_3281_restore_experience_venue_text(uuid) IS
  '#3281 3d: re-stores theme.experience_meta.venue_text from the persisted first stop '
  '(issue_4420_experience_venue_line). Returns true when it changed.';
REVOKE ALL ON FUNCTION public.issue_3281_restore_experience_venue_text(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_restore_experience_venue_text(uuid) TO service_role;

-- Re-emitted from 20281203034490 (#4490); only the block marked "#3281 3d" is new.
CREATE OR REPLACE FUNCTION public.issue_3281_apply_experience_r3_settings(p_event_id uuid, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope text;
  v_spacing integer;
  v_notice integer;
  v_prev_scope text;
  v_prev_spacing integer;
  v_prev_notice integer;
  v_stop jsonb;
  v_order integer;
  v_offset integer;
  v_shared boolean;
  -- #3281 3d
  v_ordinal bigint;
  v_visibility text;
  v_explicit integer[] := ARRAY[]::integer[];
  v_explicit_vis text[] := ARRAY[]::text[];
  v_prev jsonb;
  v_location_mode text;
  v_fallback text;
  v_match_vis text;
  v_public_street boolean;
  v_ident text;
  v_row_place text;
  v_row_street text;
  v_row_vis text;
BEGIN
  IF p_payload IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(capacity_scope, 'total'),
         COALESCE(booking_spacing_minutes, 30),
         COALESCE(min_notice_minutes, 120)
    INTO v_prev_scope, v_prev_spacing, v_prev_notice
    FROM public.events
   WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Absent keys keep the persisted value so older Host clients cannot reset R3.
  IF (p_payload ? 'capacity_scope') OR (p_payload ? 'capacityScope') THEN
    v_scope := COALESCE(
      NULLIF(p_payload->>'capacity_scope', ''),
      NULLIF(p_payload->>'capacityScope', ''),
      v_prev_scope,
      'total'
    );
  ELSE
    v_scope := COALESCE(v_prev_scope, 'total');
  END IF;
  IF v_scope NOT IN ('total', 'per_day', 'per_start') THEN
    RAISE EXCEPTION 'capacity_scope_invalid';
  END IF;

  IF (p_payload ? 'booking_spacing_minutes')
     OR (p_payload ? 'bookingSpacingMinutes')
     OR (p_payload ? 'spacingMinutes') THEN
    v_spacing := COALESCE(
      NULLIF(p_payload->>'booking_spacing_minutes', '')::integer,
      NULLIF(p_payload->>'bookingSpacingMinutes', '')::integer,
      NULLIF(p_payload->>'spacingMinutes', '')::integer,
      v_prev_spacing,
      30
    );
  ELSE
    v_spacing := COALESCE(v_prev_spacing, 30);
  END IF;
  IF v_spacing NOT IN (15, 30, 60, 120) THEN
    RAISE EXCEPTION 'booking_spacing_invalid';
  END IF;

  IF (p_payload ? 'min_notice_minutes') OR (p_payload ? 'minNoticeMinutes') THEN
    v_notice := COALESCE(
      NULLIF(p_payload->>'min_notice_minutes', '')::integer,
      NULLIF(p_payload->>'minNoticeMinutes', '')::integer,
      v_prev_notice,
      120
    );
  ELSE
    v_notice := COALESCE(v_prev_notice, 120);
  END IF;
  IF v_notice < 0 OR v_notice > 10080 THEN
    RAISE EXCEPTION 'min_notice_invalid';
  END IF;

  -- #4490: Rule A (per_day needed one start per day) is gone. Per-day spots
  -- now count every booking on that local day (issue_3281_ticket_type_slot_taken).

  -- #4490: spots shared across price options. Absent keys keep the stored
  -- value, so older Host clients never flip an existing experience.
  IF (p_payload ? 'spots_shared') OR (p_payload ? 'spotsShared') THEN
    v_shared := COALESCE(
      (p_payload->>'spots_shared')::boolean,
      (p_payload->>'spotsShared')::boolean
    );
  END IF;

  UPDATE public.events SET
    capacity_scope = v_scope,
    booking_spacing_minutes = v_spacing::smallint,
    min_notice_minutes = v_notice,
    spots_shared = COALESCE(v_shared, spots_shared),
    updated_at = now()
  WHERE id = p_event_id;

  IF p_payload ? 'stops' AND jsonb_typeof(p_payload->'stops') = 'array' THEN
    FOR v_stop IN SELECT * FROM jsonb_array_elements(p_payload->'stops')
    LOOP
      v_order := COALESCE((v_stop->>'stop_order')::integer, (v_stop->>'stopOrder')::integer);
      IF v_order IS NULL THEN
        CONTINUE;
      END IF;
      -- Only rewrite offsets when the stop object carries the key (title-only
      -- updates that include a stop snapshot without offsets must not NULL them).
      IF (v_stop ? 'start_offset_minutes') OR (v_stop ? 'startOffsetMinutes') THEN
        v_offset := COALESCE(
          NULLIF(v_stop->>'start_offset_minutes', '')::integer,
          NULLIF(v_stop->>'startOffsetMinutes', '')::integer
        );
        UPDATE public.experience_stops
           SET start_offset_minutes = v_offset
         WHERE event_id = p_event_id AND stop_order = v_order;
      END IF;
    END LOOP;
  END IF;

  -- #3281 3d: each stop's address setting. A stop object that says it sets it
  -- (validated). A stop object without the key keeps its own setting by IDENTITY, never
  -- by position: when this statement changed, added or removed stops, the stops as they
  -- were are remembered (issue_3281_stop_identity_snapshot / the publish memory), and a
  -- key-less stop takes the most restrictive setting of every remembered stop it could
  -- be: the stop id it sends, the same map place id, the same street. "public" is
  -- carried only while the street is unchanged (a key-less edit never makes a new
  -- street public). A key-less stop that is none of them takes the most restrictive setting the
  -- experience already uses (host_sends over after_booking), never "public".
  v_prev := NULLIF(pg_catalog.current_setting('mingla.issue_3281_prev_stop_visibility', true), '')::jsonb;
  IF v_prev IS NOT NULL THEN
    PERFORM pg_catalog.set_config('mingla.issue_3281_prev_stop_visibility', '', true);
    IF v_prev->>'event_id' IS DISTINCT FROM p_event_id::text
       OR (v_prev->>'stamp')::timestamptz IS DISTINCT FROM pg_catalog.statement_timestamp()
       OR jsonb_typeof(v_prev->'stops') IS DISTINCT FROM 'array' THEN
      v_prev := NULL;
    END IF;
  END IF;

  IF p_payload ? 'stops' AND jsonb_typeof(p_payload->'stops') = 'array' THEN
    FOR v_stop, v_ordinal IN
      SELECT value, ordinality FROM jsonb_array_elements(p_payload->'stops') WITH ORDINALITY
    LOOP
      IF jsonb_typeof(v_stop) IS DISTINCT FROM 'object' THEN
        CONTINUE;
      END IF;
      -- The writers order a stop by its stop_order, else by its position from 0.
      v_order := COALESCE(NULLIF(v_stop->>'stop_order', '')::integer,
                          NULLIF(v_stop->>'stopOrder', '')::integer,
                          (v_ordinal - 1)::integer);
      v_visibility := NULLIF(COALESCE(v_stop->>'address_visibility', v_stop->>'addressVisibility'), '');
      IF v_visibility IS NULL THEN
        CONTINUE;
      END IF;
      IF v_visibility NOT IN ('public', 'after_booking', 'host_sends') THEN
        RAISE EXCEPTION 'stop_address_visibility_invalid';
      END IF;
      UPDATE public.experience_stops
         SET address_visibility = v_visibility
       WHERE event_id = p_event_id AND stop_order = v_order
         AND address_visibility IS DISTINCT FROM v_visibility;
      v_explicit := v_explicit || v_order;
      v_explicit_vis := v_explicit_vis || v_visibility;
    END LOOP;
  END IF;

  IF v_prev IS NOT NULL AND p_payload ? 'stops' AND jsonb_typeof(p_payload->'stops') = 'array' THEN
    -- The most restrictive setting already in use (remembered or stated now); a stop
    -- with no identity never gets less than after_booking.
    SELECT CASE max(CASE x.v WHEN 'host_sends' THEN 3 WHEN 'after_booking' THEN 2 ELSE 1 END)
             WHEN 3 THEN 'host_sends' ELSE 'after_booking' END
      INTO v_fallback
      FROM (
        SELECT e->>'v' AS v FROM jsonb_array_elements(v_prev->'stops') e
        UNION ALL
        SELECT unnest(v_explicit_vis)
      ) x
     WHERE x.v IN ('public', 'after_booking', 'host_sends');
    v_fallback := COALESCE(v_fallback, 'after_booking');

    FOR v_stop, v_ordinal IN
      SELECT value, ordinality FROM jsonb_array_elements(p_payload->'stops') WITH ORDINALITY
    LOOP
      IF jsonb_typeof(v_stop) IS DISTINCT FROM 'object' THEN
        CONTINUE;
      END IF;
      v_order := COALESCE(NULLIF(v_stop->>'stop_order', '')::integer,
                          NULLIF(v_stop->>'stopOrder', '')::integer,
                          (v_ordinal - 1)::integer);
      IF v_order = ANY (v_explicit) THEN
        CONTINUE;
      END IF;
      SELECT s.place_id, s.address, s.address_visibility
        INTO v_row_place, v_row_street, v_row_vis
        FROM public.experience_stops s
       WHERE s.event_id = p_event_id AND s.stop_order = v_order;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      -- Every remembered stop this one could be: the stop id it sends, the same map
      -- place id, the same street. The most restrictive of them wins, so a key-less or
      -- mis-id'd stop never ends less private than any stop it might be (a stop id that
      -- agrees with neither the row's place nor its street is only one candidate).
      -- "public" survives only when a remembered public stop has this very street.
      v_ident := NULLIF(COALESCE(v_stop->>'id', v_stop->>'stop_id', v_stop->>'stopId'), '');
      SELECT CASE max(CASE e->>'v' WHEN 'host_sends' THEN 3 WHEN 'after_booking' THEN 2 ELSE 1 END)
               WHEN 3 THEN 'host_sends' WHEN 2 THEN 'after_booking' WHEN 1 THEN 'public' END,
             bool_or(e->>'a' = COALESCE(v_row_street, '') AND e->>'v' = 'public')
        INTO v_match_vis, v_public_street
        FROM jsonb_array_elements(v_prev->'stops') e
       WHERE e->>'v' IN ('public', 'after_booking', 'host_sends')
         AND ((v_ident IS NOT NULL AND e->>'id' = v_ident)
              OR (NULLIF(v_row_place, '') IS NOT NULL AND e->>'p' = v_row_place)
              OR (NULLIF(v_row_street, '') IS NOT NULL AND e->>'a' = v_row_street));

      IF v_match_vis IS NOT NULL THEN
        v_visibility := v_match_vis;
        IF v_visibility = 'public' AND NOT COALESCE(v_public_street, false) THEN
          v_visibility := 'after_booking';
        END IF;
      ELSE
        v_visibility := v_fallback;
      END IF;

      IF v_row_vis IS DISTINCT FROM v_visibility THEN
        UPDATE public.experience_stops
           SET address_visibility = v_visibility
         WHERE event_id = p_event_id AND stop_order = v_order;
      END IF;
    END LOOP;
  END IF;

  -- Single location: every stop shares stop 1's place, so it shares its setting.
  SELECT location_mode INTO v_location_mode FROM public.events WHERE id = p_event_id;
  IF v_location_mode = 'single' THEN
    UPDATE public.experience_stops s
       SET address_visibility = first_stop.address_visibility
      FROM (
        SELECT f.address_visibility
          FROM public.experience_stops f
         WHERE f.event_id = p_event_id
         ORDER BY f.stop_order
         LIMIT 1
      ) AS first_stop
     WHERE s.event_id = p_event_id
       AND s.address_visibility IS DISTINCT FROM first_stop.address_visibility;
  END IF;

  -- The stored venue line follows the persisted first stop (one owner: the stops).
  PERFORM public.issue_3281_restore_experience_venue_text(p_event_id);
END;
$function$;

-- A write that does not go through the RPCs (the owner's direct table write) keeps the
-- stored venue line in step with the first stop too.
CREATE OR REPLACE FUNCTION public.issue_3281_stop_visibility_venue_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.stop_order = (SELECT min(s.stop_order) FROM public.experience_stops s
                        WHERE s.event_id = NEW.event_id) THEN
    PERFORM public.issue_3281_restore_experience_venue_text(NEW.event_id);
  END IF;
  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_stop_visibility_venue_line() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_3281_stop_visibility_venue_line ON public.experience_stops;
CREATE TRIGGER issue_3281_stop_visibility_venue_line
  AFTER UPDATE OF address_visibility, stop_order, address ON public.experience_stops
  FOR EACH ROW
  -- address: a street change on the first stop (which the street-change trigger may
  -- withhold in the same row) re-stores the line, so it never keeps an old public street.
  WHEN (OLD.address_visibility IS DISTINCT FROM NEW.address_visibility
        OR OLD.stop_order IS DISTINCT FROM NEW.stop_order
        OR OLD.address IS DISTINCT FROM NEW.address)
  EXECUTE FUNCTION public.issue_3281_stop_visibility_venue_line();

-- A public stop whose street changes without the writer restating its setting (an
-- older client, an admin edit) is withheld again until the host says otherwise. Only
-- "public" moves, and only towards less revealing.
CREATE OR REPLACE FUNCTION public.issue_3281_stop_street_change_withholds()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.address_visibility = 'public'
     AND NEW.address_visibility = 'public'
     AND NEW.address IS DISTINCT FROM OLD.address THEN
    NEW.address_visibility := 'after_booking';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_stop_street_change_withholds() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_3281_stop_street_change_withholds ON public.experience_stops;
CREATE TRIGGER issue_3281_stop_street_change_withholds
  BEFORE UPDATE OF address ON public.experience_stops
  FOR EACH ROW
  EXECUTE FUNCTION public.issue_3281_stop_street_change_withholds();

-- ── 16. Ari read-back (F-E): every stop says its setting, so an edit keeps it ─────────
-- Re-emitted from its live body (20271123003281, is_free from 20280806003645); only the
-- 'address_visibility' line is new.
CREATE OR REPLACE FUNCTION public.issue_1973_current_experience_payload(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_stops jsonb;
  v_ticket public.ticket_types%ROWTYPE;
  v_options jsonb;
  v_when jsonb;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id=p_event_id AND deleted_at IS NULL;
  IF NOT FOUND OR v_event.event_type <> 'experience' THEN RAISE EXCEPTION 'experience_not_found'; END IF;
  IF public.biz_brand_effective_rank(v_event.brand_id,auth.uid()) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'insufficient_event_permission';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'stop_order',s.stop_order,'place_id',s.place_id,'place_name',s.place_name,
      'address',s.address,'city',s.city,'region',s.region,'country_code',s.country_code,
      'lat',s.lat,'lng',s.lng,'coordinate_precision',s.coordinate_precision,
      'image_urls',s.image_urls,'start_time',s.start_time,
      'start_offset_minutes',s.start_offset_minutes,
      'address_visibility',s.address_visibility,
      'price_cents',s.price_cents,
      'ai_description',s.ai_description
    ) ORDER BY s.stop_order),'[]'::jsonb)
    INTO v_stops FROM public.experience_stops s WHERE s.event_id=p_event_id;
  SELECT * INTO v_ticket FROM public.ticket_types
   WHERE event_id=p_event_id AND deleted_at IS NULL ORDER BY display_order,created_at LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', tt.id,
      'name', tt.name,
      'price_cents', tt.price_cents,
      'price_basis', tt.price_basis,
      'block_minutes', tt.block_minutes,
      'min_blocks', tt.min_blocks,
      'max_blocks', tt.max_blocks,
      'group_max', tt.group_max,
      'capacity', CASE WHEN tt.is_unlimited THEN NULL ELSE tt.quantity_total END,
      'is_hidden', tt.is_hidden
    ) ORDER BY tt.display_order, tt.created_at), '[]'::jsonb)
    INTO v_options
    FROM public.ticket_types tt
   WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL;
  v_when := COALESCE(v_event.theme->'experience_meta'->'when_draft','{}'::jsonb);
  RETURN jsonb_build_object(
    'capacity_scope', COALESCE(v_event.capacity_scope, 'total'),
    'booking_spacing_minutes', COALESCE(v_event.booking_spacing_minutes, 30),
    'min_notice_minutes', COALESCE(v_event.min_notice_minutes, 120),
    'title',v_event.title,'description',v_event.description,
    'experience_intents',COALESCE(to_jsonb(v_event.experience_intents),'[]'::jsonb),
    'currency',v_event.currency,'location_mode',v_event.location_mode,
    'pricing_mode',v_event.pricing_mode,'whole_price_cents',v_event.whole_price_cents,
    'is_free',public.issue_3645_experience_is_free(p_event_id),
    'capacity',CASE WHEN v_ticket.is_unlimited THEN NULL ELSE v_ticket.quantity_total END,
    'pass_tax',v_event.pass_tax,'pass_mingla_fee',v_event.pass_mingla_fee,
    'pass_service_fee',v_event.pass_service_fee,'stops',v_stops,
    'price_options', v_options,
    'whenMode',COALESCE(v_when->>'whenMode',CASE WHEN v_event.is_recurring THEN 'recurring' WHEN v_event.is_multi_date THEN 'multi_date' ELSE 'single' END),
    'when',v_when->'when','multiDates',v_when->'multiDates',
    'recurrence_rules',COALESCE(v_when->'recurrence_rules',v_event.recurrence_rules),
    'timezone',COALESCE(v_when->>'timezone',v_event.timezone),
    'cover',jsonb_build_object(
      'coverMediaUrl',v_event.cover_media_url,'coverMediaPosterUrl',v_event.cover_media_poster_url,
      'coverMediaType',v_event.cover_media_type,'coverMediaProvider',v_event.cover_media_provider,
      'coverMediaSourceUrl',v_event.cover_media_source_url,'coverMediaCredit',v_event.cover_media_credit,
      'coverMediaCreditUrl',v_event.cover_media_credit_url,'coverMediaAlt',v_event.cover_media_alt,
      'coverGallery',COALESCE(v_event.cover_media_gallery,'[]'::jsonb)
    )
  );
END;
$$;

-- ── 17. Backfill the stored venue line from the persisted stops ───────────────────────
CREATE OR REPLACE FUNCTION public.issue_3281_backfill_experience_venue_text()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_count integer := 0;
BEGIN
  FOR v_id IN SELECT e.id FROM public.events e WHERE e.event_type = 'experience' ORDER BY e.id LOOP
    IF public.issue_3281_restore_experience_venue_text(v_id) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END
$function$;

COMMENT ON FUNCTION public.issue_3281_backfill_experience_venue_text() IS
  '#3281 3d: re-stores every experience''s venue_text from its persisted first stop. '
  'Idempotent; run once by 20290102003281. Not callable by app clients.';
REVOKE ALL ON FUNCTION public.issue_3281_backfill_experience_venue_text() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_backfill_experience_venue_text() TO service_role;

DO $backfill$
DECLARE
  v_count integer;
BEGIN
  v_count := public.issue_3281_backfill_experience_venue_text();
  RAISE NOTICE '#3281 3d: % experience venue line(s) rewritten', v_count;
END
$backfill$;

-- ── 18. Grants (values equal the live ACLs) and the #2489 gate registry ───────────────
REVOKE ALL ON FUNCTION public.issue_4420_experience_venue_line(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4420_experience_venue_line(uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4420_stored_venue_text(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4420_stored_venue_text(jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.issue_3281_apply_experience_r3_settings(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_apply_experience_r3_settings(uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.issue_1973_current_experience_payload(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_1973_current_experience_payload(uuid) TO authenticated, service_role;

-- #2489 SC-25 / #3081: the registry declares exactly the objects that call the shared
-- theme gate (issue_2489_address_withheld / issue_2489_public_theme). The venue line and
-- the stored venue text now follow the per-stop rule instead, so they leave the
-- registry; the new per-stop helpers never call the theme gate, so they are not added.
DELETE FROM public.issue_2489_gate_carriers
 WHERE object_name IN ('issue_4420_experience_venue_line', 'issue_4420_stored_venue_text');

-- ── 19. Self-verify ───────────────────────────────────────────────────────────────────
DO $verify$
DECLARE
  r record;
  v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pg_public_experience_by_slug(text,text)', 'issue_3281_stop_street(s.address_visibility', 'ex.hide_address THEN NULL'),
    ('public.pg_brand_experiences_for_place(uuid)', 'issue_3281_stop_address_withheld(s.address_visibility)', 'issue_2489_address_withheld'),
    ('public.pg_eligible_experiences_for_deck(double precision,double precision,double precision,text[],timestamp with time zone,uuid[],integer)', 'issue_3281_stop_place_id(s.address_visibility', 'issue_4420_stop_'),
    ('public.links_page_week()', 'issue_3281_stop_coordinate(stop_point.address_visibility', 'issue_4420_stop_coordinate(e.theme, stop_point'),
    ('public.discover_v2_items(text,text[],double precision,double precision,double precision,text,jsonb,integer,integer)', 'issue_3281_stop_coordinate(s.address_visibility', 'issue_4420_stop_coordinate(e.theme,s.'),
    ('public.discover_v2_city_context(text[],double precision,double precision,double precision,text)', 'issue_3281_stop_coordinate(s.address_visibility', 'issue_4420_stop_coordinate(e.theme,s.'),
    ('public.discover_v2_nearest_city(double precision,double precision)', 'issue_3281_stop_coordinate(s.address_visibility', 'issue_4420_stop_coordinate(e.theme,s.'),
    ('public.public_search_source_facts(text,text)', 'issue_3281_stop_address_withheld(s.address_visibility)', 'THEN public.issue_4420_experience_venue_line'),
    ('public.business_event_notice_snapshot(uuid)', '''|host_sends''', NULL),
    ('public.issue_1973_agent_experience_payload(jsonb)', '''address_visibility''', NULL),
    ('public.biz_publish_experience(uuid,jsonb,boolean)', 'issue_3281_remember_stop_visibility(p_event_id)', NULL),
    ('public.issue_4420_experience_venue_line(uuid,jsonb)', 'issue_3281_stop_address_withheld', 'issue_2489_address_withheld'),
    ('public.issue_4420_stored_venue_text(jsonb,jsonb)', 'issue_3281_stop_address_withheld', 'issue_2489_address_withheld')
  ) v(sig, must_have, must_not_have) LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF position(r.must_have IN v_def) = 0
       OR (r.must_not_have IS NOT NULL AND position(r.must_not_have IN v_def) > 0) THEN
      RAISE EXCEPTION 'issue_3281_verify: % is not on the per-stop rule', r.sig USING ERRCODE = 'PT409';
    END IF;
  END LOOP;
END;
$verify$;

COMMIT;
