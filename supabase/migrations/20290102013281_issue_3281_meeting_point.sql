-- =====================================================================================
-- Issue #3281 3e — "I'll send it" always has a way out.
--
-- A stop set to 'host_sends' (20290102003281) shows guests the place name and area
-- only. This file gives the host the way to send each booking its meeting point, and
-- the guest a way to read it:
--
--   experience_meeting_points   one row per order: the host's words for that booking.
--                               Written only by the send RPCs below (no write policy).
--   biz_experience_send_meeting_point(order, text)
--                               one booking; each guest gets their own notification
--                               (buyer_meeting_point_sent, one per revision).
--   biz_experience_send_meeting_point_to_date(event, date, text)
--                               every booking whose booked start falls on that local
--                               date at once; each guest still gets their own
--                               notification. A booking that had its own send keeps it
--                               (a per-booking send always overrides a date send).
--   issue_3281_booked_experience_stops(order)   service role: the booked view of the
--                               stops (street and pin, or the meeting point state).
--   pg_my_experience_stops(order)   the same, to the order's buyer or a holder of one
--                               of its valid or used tickets only.
--   pg_notify_reminders_enqueue  one more block: the host team (event manager and up)
--                               is reminded 24 h and 2 h before a booked start while
--                               the meeting point is unsent, and at once for a booking
--                               made less than 2 h before its start (once per order).
--
-- Re-emitted: pg_notify_reminders_enqueue (one counted insertion into its live body from
-- 20280217003281_issue_3281_production_order_repair.sql, pinned by md5).
--
-- Static SQL only. Conflicts raise PT409 (never 40001).
--
-- ORDERING: strictly greater than 20290102003281 (3d), which it needs.
-- =====================================================================================

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── Guards (fail closed) ──────────────────────────────────────────────────────────────
DO $drift$
DECLARE v_actual text;
BEGIN
  SELECT md5(pg_get_functiondef('public.pg_notify_reminders_enqueue(integer,text,integer)'::regprocedure))
    INTO v_actual;
  IF v_actual IS DISTINCT FROM 'ee43b7eae9deff41eadbe947b587b8e9' THEN
    RAISE EXCEPTION 'issue_3281_drift: pg_notify_reminders_enqueue expected ee43b7eae9deff41eadbe947b587b8e9, got %',
      v_actual USING ERRCODE = 'PT409';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'public.experience_stops'::regclass AND attname = 'address_visibility'
       AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'issue_3281_drift: experience_stops.address_visibility is missing (apply 20290102003281 first)'
      USING ERRCODE = 'PT409';
  END IF;
END;
$drift$;

-- ── 1. The meeting point ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.experience_meeting_points (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  meeting_point text NOT NULL
    CONSTRAINT experience_meeting_points_text_check
    CHECK (char_length(btrim(meeting_point)) BETWEEN 1 AND 500),
  sent_at timestamptz NOT NULL,
  sent_by uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  -- 'order': sent to this booking; 'date': sent to every booking on its date.
  source text NOT NULL DEFAULT 'order'
    CONSTRAINT experience_meeting_points_source_check CHECK (source IN ('order', 'date')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS experience_meeting_points_event_idx
  ON public.experience_meeting_points (event_id);

COMMENT ON TABLE public.experience_meeting_points IS
  '#3281 3e: the meeting point a host sent one booking of an experience with an "I''ll send '
  'it" stop. Written only by biz_experience_send_meeting_point(_to_date); read by the brand '
  'team and the booking''s own guests.';

ALTER TABLE public.experience_meeting_points ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.experience_meeting_points FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.experience_meeting_points TO authenticated;
GRANT ALL ON TABLE public.experience_meeting_points TO service_role;

-- The order's buyer (paid or partly refunded), a holder of one of its valid or used
-- tickets, or a live #4473 shared holder of it, while the order is not cancelled (a
-- no-refund cancellation keeps payment_status paid). Owner rights so the check reads
-- orders and tickets without row policies.
CREATE OR REPLACE FUNCTION public.issue_3281_caller_booked_order(p_order_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM public.orders o
         WHERE o.id = p_order_id
           AND o.buyer_user_id = auth.uid()
           AND o.payment_status IN ('paid', 'partial_refund')
           AND o.cancelled_at IS NULL)
      OR EXISTS (
        SELECT 1 FROM public.tickets t
          JOIN public.orders o ON o.id = t.order_id
         WHERE t.order_id = p_order_id
           AND t.holder_user_id = auth.uid()
           AND t.status IN ('valid', 'used')
           AND o.cancelled_at IS NULL)
      OR EXISTS (
        SELECT 1 FROM public.purchase_shared_holders s
          JOIN public.orders o ON o.id = s.source_id
         WHERE s.source_id = p_order_id
           AND s.kind = 'order'
           AND s.user_id = auth.uid()
           AND s.revoked_at IS NULL
           AND o.payment_status IN ('paid', 'partial_refund')
           AND o.cancelled_at IS NULL
           AND public.issue_4473_holder_proves('order', o.id, auth.uid()))
    )
$function$;

COMMENT ON FUNCTION public.issue_3281_caller_booked_order(uuid) IS
  '#3281 3e: true when the signed-in caller bought this order (paid or partly refunded), '
  'holds one of its valid or used tickets, or is a live #4473 shared holder of it, while '
  'the order is not cancelled.';
REVOKE ALL ON FUNCTION public.issue_3281_caller_booked_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_caller_booked_order(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS experience_meeting_points_select_team ON public.experience_meeting_points;
DROP POLICY IF EXISTS experience_meeting_points_select_guest ON public.experience_meeting_points;

CREATE POLICY experience_meeting_points_select_team ON public.experience_meeting_points
  FOR SELECT TO authenticated
  USING (public.issue_3281_caller_is_stop_team(event_id));

CREATE POLICY experience_meeting_points_select_guest ON public.experience_meeting_points
  FOR SELECT TO authenticated
  USING (public.issue_3281_caller_booked_order(order_id));

COMMENT ON POLICY experience_meeting_points_select_team ON public.experience_meeting_points IS
  '#3281 3e: the brand team (read rank) reads its experiences'' meeting points.';
COMMENT ON POLICY experience_meeting_points_select_guest ON public.experience_meeting_points IS
  '#3281 3e: the booking''s buyer or ticket holder reads its own meeting point.';

-- ── 2. Notification categories ────────────────────────────────────────────────────────
INSERT INTO public.notification_categories
  (key, section, is_transactional, urgency, default_channels, reach_mode, active)
VALUES
  ('buyer_meeting_point_sent', 'Purchases', true, 'high',
   ARRAY['inapp', 'push', 'email', 'sms'], 'reach_once', true)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.notification_categories
  (key, section, is_transactional, urgency, default_channels, reach_mode, active)
SELECT 'business.meeting_point_due', c.section, c.is_transactional, c.urgency,
       c.default_channels, c.reach_mode, c.active
  FROM public.notification_categories c
 WHERE c.key = 'business.venue_order_unacknowledged'
ON CONFLICT (key) DO NOTHING;

DO $categories$
BEGIN
  IF (SELECT count(*) FROM public.notification_categories
       WHERE key IN ('buyer_meeting_point_sent', 'business.meeting_point_due')) <> 2 THEN
    RAISE EXCEPTION 'issue_3281_meeting_point: notification categories missing' USING ERRCODE = 'PT409';
  END IF;
END;
$categories$;

-- ── 3. Shared facts of one experience order (service role) ────────────────────────────
-- The booked start: the order's own booked start, else its date's start.
CREATE OR REPLACE FUNCTION public.issue_3281_order_booked_start(p_order_id uuid)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(o.booked_start_at, d.start_at)
    FROM public.orders o
    LEFT JOIN public.event_dates d ON d.id = o.event_date_id AND d.event_id = o.event_id
   WHERE o.id = p_order_id
$function$;

-- A time zone name the database knows, else UTC (an unknown name never breaks a sweep).
CREATE OR REPLACE FUNCTION public.issue_3281_safe_timezone(p_zone text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(
    (SELECT z.name FROM pg_catalog.pg_timezone_names z
      WHERE z.name = NULLIF(pg_catalog.btrim(p_zone), '') LIMIT 1),
    'UTC')
$function$;

REVOKE ALL ON FUNCTION public.issue_3281_order_booked_start(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_3281_safe_timezone(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_order_booked_start(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_3281_safe_timezone(text) TO service_role;

-- ── 4. Writing one booking's meeting point (the single writer of the table) ──────────
-- Returns 'sent' | 'updated' | 'unchanged'. On 'sent' / 'updated' it enqueues one
-- buyer_meeting_point_sent row for the order's buyer (the holder of a transferred
-- ticket reads it in the app). The text rides only in the outbox payload, which the
-- dispatcher puts in the email alone.
CREATE OR REPLACE FUNCTION public.issue_3281_write_meeting_point(
  p_order_id uuid,
  p_text text,
  p_source text,
  p_actor uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_text text := btrim(p_text);
  v_prior public.experience_meeting_points%ROWTYPE;
  v_row public.experience_meeting_points%ROWTYPE;
  v_order record;
  v_status text;
  v_contact text;
  v_start timestamptz;
BEGIN
  SELECT o.id, o.event_id, o.buyer_user_id, o.buyer_email, o.buyer_phone_e164,
         e.brand_id, e.title, e.timezone
    INTO v_order
    FROM public.orders o
    JOIN public.events e ON e.id = o.event_id
   WHERE o.id = p_order_id;

  SELECT * INTO v_prior FROM public.experience_meeting_points WHERE order_id = p_order_id FOR UPDATE;

  IF FOUND AND v_prior.meeting_point = v_text THEN
    -- Same words: nothing to send. A per-booking send of the words a date send already
    -- delivered makes this booking its own (a later date send leaves it alone).
    IF p_source = 'order' AND v_prior.source <> 'order' THEN
      UPDATE public.experience_meeting_points SET source = 'order', updated_at = now()
       WHERE order_id = p_order_id;
    END IF;
    RETURN jsonb_build_object('status', 'unchanged', 'sentAt', v_prior.sent_at,
                              'revision', v_prior.revision);
  END IF;

  INSERT INTO public.experience_meeting_points AS mp
    (order_id, event_id, meeting_point, sent_at, sent_by, revision, source, updated_at)
  VALUES (p_order_id, v_order.event_id, v_text, now(), p_actor, 1, p_source, now())
  ON CONFLICT (order_id) DO UPDATE
    SET meeting_point = EXCLUDED.meeting_point,
        sent_at = EXCLUDED.sent_at,
        sent_by = EXCLUDED.sent_by,
        revision = mp.revision + 1,
        source = EXCLUDED.source,
        updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_row;

  v_status := CASE WHEN v_row.revision = 1 THEN 'sent' ELSE 'updated' END;
  v_contact := COALESCE(v_order.buyer_phone_e164, v_order.buyer_email);
  v_start := public.issue_3281_order_booked_start(p_order_id);

  IF v_order.buyer_user_id IS NOT NULL OR v_contact IS NOT NULL THEN
    INSERT INTO public.notification_outbox (
      category_key, user_id, contact, brand_id, payload, idempotency_key, country_code
    ) VALUES (
      'buyer_meeting_point_sent',
      v_order.buyer_user_id,
      v_contact,
      v_order.brand_id,
      jsonb_strip_nulls(jsonb_build_object(
        'order_id', p_order_id,
        'event_id', v_order.event_id,
        'kind', 'experience',
        'event_title', v_order.title,
        'reserved_for', v_start,
        'timezone', public.issue_3281_safe_timezone(v_order.timezone),
        'revision', v_row.revision,
        'claimed', v_order.buyer_user_id IS NOT NULL,
        'meeting_point', v_row.meeting_point
      )),
      'buyer_meeting_point_sent:' || p_order_id::text || ':' || v_row.revision::text,
      public.mingla_e164_country(v_contact)
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('status', v_status, 'sentAt', v_row.sent_at, 'revision', v_row.revision);
END
$function$;

COMMENT ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) IS
  '#3281 3e: the one writer of experience_meeting_points and its buyer_meeting_point_sent '
  'notification. Called only by the two send RPCs after their checks.';
REVOKE ALL ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) TO service_role;

-- True when the experience has at least one "I'll send it" stop.
CREATE OR REPLACE FUNCTION public.issue_3281_experience_needs_meeting_point(p_event_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.experience_stops s
     WHERE s.event_id = p_event_id AND s.address_visibility = 'host_sends')
$function$;
REVOKE ALL ON FUNCTION public.issue_3281_experience_needs_meeting_point(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_experience_needs_meeting_point(uuid) TO service_role;

-- Meeting point words: 1 to 500 characters after trimming, and at least one character
-- that is not whitespace, a control character, or an invisible or format character (a
-- line of tabs and newlines, or of blank-looking letters, is not a meeting point).
-- Postgres regular expressions have no Unicode category classes, so the invisible and
-- format characters are listed: no-break and other spaces; soft hyphen U+00AD; combining
-- grapheme joiner U+034F; Arabic letter mark U+061C; Hangul fillers U+115F, U+1160,
-- U+3164, U+FFA0; Khmer invisible vowels U+17B4-U+17B5; Mongolian free variation
-- selectors and vowel separator U+180B-U+180F; zero-width, bidi and invisible operator
-- controls U+200B-U+200F, U+202A-U+202E, U+2060-U+206F; Braille blank U+2800; variation
-- selectors U+FE00-U+FE0F and U+E0100-U+E01EF; BOM U+FEFF; interlinear annotation
-- controls U+FFF9-U+FFFB; shorthand format controls U+1BCA0-U+1BCA3; musical format
-- controls U+1D173-U+1D17A; tag characters U+E0000-U+E007F.
CREATE OR REPLACE FUNCTION public.issue_3281_meeting_point_text_ok(p_text text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT p_text IS NOT NULL
    AND pg_catalog.char_length(p_text) BETWEEN 1 AND 500
    AND p_text ~ ('[^[:space:][:cntrl:]'
      || '\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f'
      || '\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164'
      || '\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb'
      || '\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e007f\U000e0100-\U000e01ef]')
$function$;

COMMENT ON FUNCTION public.issue_3281_meeting_point_text_ok(text) IS
  '#3281 3e: meeting point words are 1-500 characters and not only whitespace, invisible '
  'or control characters.';
REVOKE ALL ON FUNCTION public.issue_3281_meeting_point_text_ok(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_meeting_point_text_ok(text) TO service_role;

-- ── 5. Host: send one booking its meeting point ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.biz_experience_send_meeting_point(p_order_id uuid, p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_order record;
  v_text text := btrim(COALESCE(p_text, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT o.id, o.event_id, o.payment_status, o.cancelled_at,
         e.brand_id, e.event_type, e.deleted_at
    INTO v_order
    FROM public.orders o
    JOIN public.events e ON e.id = o.event_id
   WHERE o.id = p_order_id
   FOR UPDATE OF o;

  -- A caller with no read rank on the brand learns nothing about the order.
  IF NOT FOUND OR v_order.deleted_at IS NOT NULL
     OR NOT public.biz_is_brand_member_for_read(v_order.brand_id, v_uid) THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;
  IF public.biz_brand_effective_rank(v_order.brand_id, v_uid) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'meeting_point_forbidden';
  END IF;
  IF v_order.event_type IS DISTINCT FROM 'experience' THEN
    RAISE EXCEPTION 'meeting_point_not_experience';
  END IF;
  IF v_order.payment_status NOT IN ('paid', 'partial_refund') OR v_order.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'meeting_point_order_inactive';
  END IF;
  IF NOT public.issue_3281_experience_needs_meeting_point(v_order.event_id) THEN
    RAISE EXCEPTION 'meeting_point_not_needed';
  END IF;
  IF NOT public.issue_3281_meeting_point_text_ok(v_text) THEN
    RAISE EXCEPTION 'meeting_point_text_invalid';
  END IF;

  RETURN public.issue_3281_write_meeting_point(p_order_id, v_text, 'order', v_uid);
END
$function$;

COMMENT ON FUNCTION public.biz_experience_send_meeting_point(uuid, text) IS
  '#3281 3e: the host (event manager and up) sends one booking its meeting point. Returns '
  '{status: sent|updated|unchanged, sentAt, revision}; the guest is notified once per '
  'revision. Errors: not_authenticated, order_not_found, meeting_point_forbidden, '
  'meeting_point_not_experience, meeting_point_order_inactive, meeting_point_not_needed, '
  'meeting_point_text_invalid.';
REVOKE ALL ON FUNCTION public.biz_experience_send_meeting_point(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_experience_send_meeting_point(uuid, text) TO authenticated, service_role;

-- ── 6. Host: send every booking on one date at once ───────────────────────────────────
-- p_date is the local calendar date, in the experience's time zone, of each booking's
-- booked start. A booking whose meeting point was sent to it alone keeps it.
CREATE OR REPLACE FUNCTION public.biz_experience_send_meeting_point_to_date(
  p_event_id uuid,
  p_date date,
  p_text text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_event record;
  v_text text := btrim(COALESCE(p_text, ''));
  v_zone text;
  v_order record;
  v_result jsonb;
  v_sent integer := 0;
  v_updated integer := 0;
  v_unchanged integer := 0;
  v_kept integer := 0;
  v_orders integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT e.id, e.brand_id, e.event_type, e.timezone, e.deleted_at
    INTO v_event
    FROM public.events e
   WHERE e.id = p_event_id
   FOR UPDATE;

  IF NOT FOUND OR v_event.deleted_at IS NOT NULL
     OR NOT public.biz_is_brand_member_for_read(v_event.brand_id, v_uid) THEN
    RAISE EXCEPTION 'experience_not_found';
  END IF;
  IF public.biz_brand_effective_rank(v_event.brand_id, v_uid) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'meeting_point_forbidden';
  END IF;
  IF v_event.event_type IS DISTINCT FROM 'experience' THEN
    RAISE EXCEPTION 'meeting_point_not_experience';
  END IF;
  IF NOT public.issue_3281_experience_needs_meeting_point(p_event_id) THEN
    RAISE EXCEPTION 'meeting_point_not_needed';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'meeting_point_date_invalid';
  END IF;
  IF NOT public.issue_3281_meeting_point_text_ok(v_text) THEN
    RAISE EXCEPTION 'meeting_point_text_invalid';
  END IF;

  v_zone := public.issue_3281_safe_timezone(v_event.timezone);

  FOR v_order IN
    SELECT o.id, mp.source AS prior_source
      FROM public.orders o
      LEFT JOIN public.experience_meeting_points mp ON mp.order_id = o.id
     WHERE o.event_id = p_event_id
       AND o.payment_status IN ('paid', 'partial_refund')
       AND o.cancelled_at IS NULL
       AND (public.issue_3281_order_booked_start(o.id) AT TIME ZONE v_zone)::date = p_date
     ORDER BY o.id
     FOR UPDATE OF o
  LOOP
    v_orders := v_orders + 1;
    IF v_order.prior_source = 'order' THEN
      v_kept := v_kept + 1;
      CONTINUE;
    END IF;
    v_result := public.issue_3281_write_meeting_point(v_order.id, v_text, 'date', v_uid);
    CASE v_result->>'status'
      WHEN 'sent' THEN v_sent := v_sent + 1;
      WHEN 'updated' THEN v_updated := v_updated + 1;
      ELSE v_unchanged := v_unchanged + 1;
    END CASE;
  END LOOP;

  IF v_orders = 0 THEN
    RAISE EXCEPTION 'meeting_point_no_bookings';
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_sent + v_updated > 0 THEN 'sent' ELSE 'unchanged' END,
    'orders', v_orders,
    'sent', v_sent,
    'updated', v_updated,
    'unchanged', v_unchanged,
    'kept', v_kept);
END
$function$;

COMMENT ON FUNCTION public.biz_experience_send_meeting_point_to_date(uuid, date, text) IS
  '#3281 3e: the host (event manager and up) sends one meeting point to every active booking '
  'whose booked start falls on p_date (the experience''s local date). Each guest gets their '
  'own notification; a booking with its own per-booking send is kept. Returns {status, '
  'orders, sent, updated, unchanged, kept}. Errors: not_authenticated, experience_not_found, '
  'meeting_point_forbidden, meeting_point_not_experience, meeting_point_not_needed, '
  'meeting_point_date_invalid, meeting_point_text_invalid, meeting_point_no_bookings.';
REVOKE ALL ON FUNCTION public.biz_experience_send_meeting_point_to_date(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.biz_experience_send_meeting_point_to_date(uuid, date, text) TO authenticated, service_role;

-- ── 7. The booked view of the stops (one owner for every booked surface) ──────────────
-- NULL for an order that is not an experience's. Streets and pins for public and
-- after_booking stops; the area and the meeting point state for host_sends stops.
CREATE OR REPLACE FUNCTION public.issue_3281_booked_experience_stops(p_order_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN e.id IS NULL THEN NULL ELSE jsonb_build_object(
    'orderId', o.id,
    'eventId', e.id,
    'bookedStartAt', public.issue_3281_order_booked_start(o.id),
    'stops', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', s.id,
          'stopOrder', s.stop_order,
          'label', NULLIF(btrim(s.place_name), ''),
          'placeName', s.place_name,
          'areaLine', public.issue_3281_stop_area_line(s.city, s.region, s.country_code),
          'addressVisibility', s.address_visibility,
          'address', CASE WHEN s.address_visibility = 'host_sends' THEN NULL ELSE NULLIF(s.address, '') END,
          'lat', CASE WHEN s.address_visibility = 'host_sends' THEN NULL ELSE s.lat END,
          'lng', CASE WHEN s.address_visibility = 'host_sends' THEN NULL ELSE s.lng END
        ) ORDER BY s.stop_order)
        FROM public.experience_stops s
       WHERE s.event_id = e.id), '[]'::jsonb),
    'meetingPoint', (
      SELECT jsonb_build_object(
          'state', CASE
            WHEN NOT need.needed THEN 'not_needed'
            WHEN mp.order_id IS NOT NULL THEN 'sent'
            ELSE 'not_sent' END,
          'text', CASE WHEN need.needed THEN mp.meeting_point END,
          'sentAt', CASE WHEN need.needed THEN mp.sent_at END,
          'revision', CASE WHEN need.needed THEN mp.revision END,
          'dueSoon', need.needed AND mp.order_id IS NULL
            AND public.issue_3281_order_booked_start(o.id) IS NOT NULL
            AND public.issue_3281_order_booked_start(o.id) <= now() + interval '24 hours')
        FROM (SELECT public.issue_3281_experience_needs_meeting_point(e.id) AS needed) need
        LEFT JOIN public.experience_meeting_points mp ON mp.order_id = o.id)
  ) END
    FROM public.orders o
    LEFT JOIN public.events e ON e.id = o.event_id AND e.event_type = 'experience'
   WHERE o.id = p_order_id
$function$;

COMMENT ON FUNCTION public.issue_3281_booked_experience_stops(uuid) IS
  '#3281 3e: the booked view of an experience order''s stops: {orderId, eventId, '
  'bookedStartAt, stops[{id, stopOrder, label, placeName, areaLine, addressVisibility, '
  'address, lat, lng}], meetingPoint{state, text, sentAt, revision, dueSoon}}. Service role '
  'only (buyerConfirmationPayload, after its possession proof).';
REVOKE ALL ON FUNCTION public.issue_3281_booked_experience_stops(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_booked_experience_stops(uuid) TO service_role;

-- Explorer: the same view, only to the order's buyer or a holder of one of its valid or
-- used tickets. Anyone else (another order, an unknown id) gets order_not_found.
CREATE OR REPLACE FUNCTION public.pg_my_experience_stops(p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF p_order_id IS NULL OR NOT public.issue_3281_caller_booked_order(p_order_id) THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;
  v_result := public.issue_3281_booked_experience_stops(p_order_id);
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;
  RETURN v_result;
END
$function$;

COMMENT ON FUNCTION public.pg_my_experience_stops(uuid) IS
  '#3281 3e: Explorer''s booked view of one experience order''s stops and meeting point '
  '(issue_3281_booked_experience_stops), for its buyer or a valid/used ticket holder only.';
REVOKE ALL ON FUNCTION public.pg_my_experience_stops(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pg_my_experience_stops(uuid) TO authenticated, service_role;

-- ── 8. Host reminders inside the reminder sweep ───────────────────────────────────────
-- One business.meeting_point_due row per host team member (brand owner plus accepted,
-- not removed members, rank event manager and up) for each active experience order
-- whose experience has an "I'll send it" stop and whose meeting point is unsent:
--   * 24 h and 2 h before the booked start (the sweep's own [v_low, v_high) window);
--   * at once, in the 2 h run, for a booking made less than 2 h before its start
--     (once per order and member: the 2 h reminder and this one never both fire).
CREATE OR REPLACE FUNCTION public.issue_3281_enqueue_meeting_point_due(
  p_lead_bucket text,
  p_low timestamptz,
  p_high timestamptz
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
  v_more integer := 0;
BEGIN
  IF p_lead_bucket NOT IN ('24h', '2h') THEN
    RAISE EXCEPTION 'issue_3281_enqueue_meeting_point_due: invalid lead bucket %', p_lead_bucket;
  END IF;

  WITH due AS (
    SELECT o.id AS order_id, o.event_id, e.brand_id, e.title,
           public.issue_3281_order_booked_start(o.id) AS start_at,
           COALESCE(o.confirmed_at, o.created_at) AS made_at,
           public.issue_3281_safe_timezone(e.timezone) AS zone,
           COALESCE(NULLIF(split_part(btrim(COALESCE(o.buyer_name, '')), ' ', 1), ''), 'your guest') AS guest
      FROM public.orders o
      JOIN public.events e ON e.id = o.event_id
     WHERE e.event_type = 'experience'
       AND e.deleted_at IS NULL
       AND e.status IN ('scheduled', 'live')
       AND o.payment_status IN ('paid', 'partial_refund')
       AND o.cancelled_at IS NULL
       AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.status = 'valid')
       AND public.issue_3281_experience_needs_meeting_point(e.id)
       AND NOT EXISTS (SELECT 1 FROM public.experience_meeting_points mp WHERE mp.order_id = o.id)
  ), picked AS (
    SELECT d.*, p_lead_bucket AS bucket FROM due d
     WHERE d.start_at >= p_low AND d.start_at < p_high
    UNION ALL
    SELECT d.*, 'now' AS bucket FROM due d
     WHERE p_lead_bucket = '2h'
       AND d.start_at > now()
       AND d.start_at - d.made_at < interval '2 hours'
       AND d.made_at >= now() - interval '1 day'
       -- inside this run's own 2 h window the 2 h reminder above covers it
       AND NOT (d.start_at >= p_low AND d.start_at < p_high)
  ), recipients AS (
    SELECT DISTINCT p.order_id, p.event_id, p.brand_id, p.title, p.start_at, p.zone,
           p.guest, p.bucket, candidate.user_id
      FROM picked p
      CROSS JOIN LATERAL (
        SELECT b.account_id AS user_id FROM public.brands b WHERE b.id = p.brand_id
        UNION
        SELECT m.user_id FROM public.brand_team_members m
         WHERE m.brand_id = p.brand_id AND m.accepted_at IS NOT NULL
      ) candidate
     WHERE candidate.user_id IS NOT NULL
       AND public.biz_brand_effective_rank(p.brand_id, candidate.user_id)
           >= public.biz_role_rank('event_manager')
  ), inserted AS (
    INSERT INTO public.notification_outbox (
      category_key, user_id, brand_id, payload, idempotency_key
    )
    SELECT
      'business.meeting_point_due',
      r.user_id,
      r.brand_id,
      jsonb_build_object(
        'title', COALESCE(NULLIF(btrim(r.title), ''), 'Your experience'),
        'body', 'Send the meeting point to ' || r.guest || ' for '
          || to_char(r.start_at AT TIME ZONE r.zone, 'Dy FMDD Mon, HH24:MI'),
        'brand_id', r.brand_id,
        'event_id', r.event_id,
        'order_id', r.order_id,
        'lead_bucket', r.bucket,
        'deep_link', 'mingla-business://event/' || r.event_id::text || '/orders/' || r.order_id::text),
      'business.meeting_point_due:' || r.order_id::text || ':' || r.user_id::text || ':' || r.bucket
      FROM recipients r
     WHERE NOT EXISTS (
       -- The at-once reminder and the 2 h reminder never both fire for one member.
       SELECT 1 FROM public.notification_outbox prior
        WHERE prior.idempotency_key = 'business.meeting_point_due:' || r.order_id::text || ':'
              || r.user_id::text || ':' || CASE WHEN r.bucket = 'now' THEN '2h' ELSE 'now' END
          AND r.bucket IN ('now', '2h'))
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_more FROM inserted;
  v_n := v_n + COALESCE(v_more, 0);
  RETURN v_n;
END
$function$;

COMMENT ON FUNCTION public.issue_3281_enqueue_meeting_point_due(text, timestamptz, timestamptz) IS
  '#3281 3e: host reminders to send a meeting point (24 h, 2 h, and at once for a booking '
  'made inside 2 h). Called by pg_notify_reminders_enqueue; idempotent per order, member '
  'and bucket.';
REVOKE ALL ON FUNCTION public.issue_3281_enqueue_meeting_point_due(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_enqueue_meeting_point_due(text, timestamptz, timestamptz) TO service_role;

-- The counted rewrite runs inside a pg_temp function (as in 20290102003281), so the
-- #1860 RLS gate reads it as a stored body, not as dynamic DDL in a DO block.
CREATE OR REPLACE FUNCTION pg_temp.issue_3281_3e_patch_reminders()
 RETURNS void
 LANGUAGE plpgsql
AS $patch$
DECLARE
  v_sig constant text := 'public.pg_notify_reminders_enqueue(integer,text,integer)';
  v_old constant text := $old$
  RETURN v_inserted;
END;$old$;
  v_new constant text := $new$
  -- #3281 3e: remind the host team to send an unsent meeting point.
  v_inserted := v_inserted
    + COALESCE(public.issue_3281_enqueue_meeting_point_due(p_lead_bucket, v_low, v_high), 0);

  RETURN v_inserted;
END;$new$;
  v_def text;
  v_count integer;
BEGIN
  v_def := pg_get_functiondef(v_sig::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'issue_3281_shape_mismatch: % expected 1 match, found %', v_sig, v_count
      USING ERRCODE = 'PT409';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF position('issue_3281_enqueue_meeting_point_due' IN pg_get_functiondef(v_sig::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'issue_3281_verify: % has no meeting point block', v_sig USING ERRCODE = 'PT409';
  END IF;
END;
$patch$;

SELECT pg_temp.issue_3281_3e_patch_reminders();
DROP FUNCTION pg_temp.issue_3281_3e_patch_reminders();

-- ── 9. Grants restated ────────────────────────────────────────────────────────────────
GRANT EXECUTE ON FUNCTION public.pg_notify_reminders_enqueue(integer, text, integer) TO service_role;


COMMIT;
