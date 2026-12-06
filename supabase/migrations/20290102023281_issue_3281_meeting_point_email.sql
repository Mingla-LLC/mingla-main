-- #3281 3e follow-up: a meeting point reaches the buyer by email too when the order has
-- both a phone and an email. Live check 6 Dec 2026 (order F2C25DC2, Harmattan Club test
-- experience): the send went out in-app, by push and by text, but the email was skipped
-- as no_contact, because the one outbox row carried COALESCE(phone, email). The host
-- sheet promises the buyer sees the words "by email". Only the writer changes; the
-- existing row is untouched, an email-only row is added beside it.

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

  -- #3281: the row above carries one contact and prefers the phone, so a buyer with
  -- both a phone and an email got the text and push but never the email, which is
  -- the one message that holds the meeting point's words. Send the email on its own
  -- row (as #4063 does for reservations). No user_id, so push and in-app stay on the
  -- row above and the buyer is not told twice.
  IF v_order.buyer_phone_e164 IS NOT NULL
     AND nullif(btrim(coalesce(v_order.buyer_email, '')), '') IS NOT NULL THEN
    INSERT INTO public.notification_outbox (
      category_key, user_id, contact, brand_id, payload, idempotency_key, country_code
    ) VALUES (
      'buyer_meeting_point_sent',
      NULL,
      lower(btrim(v_order.buyer_email)),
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
      'buyer_meeting_point_sent:' || p_order_id::text || ':' || v_row.revision::text || ':email',
      public.mingla_e164_country(v_order.buyer_phone_e164)
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('status', v_status, 'sentAt', v_row.sent_at, 'revision', v_row.revision);
END
$function$;

COMMENT ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) IS
  '#3281 3e: the one writer of experience_meeting_points and its buyer_meeting_point_sent '
  'notification (plus an email-only row when the buyer has both a phone and an email). '
  'Called only by the two send RPCs after their checks.';
REVOKE ALL ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3281_write_meeting_point(uuid, text, text, uuid) TO service_role;
