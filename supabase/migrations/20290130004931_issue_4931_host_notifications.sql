-- Issue #4931 wave 3: host notifications in the Host app.
--
--   1. Seven new team-facing categories (all business.*, so the push goes to
--      the Host OneSignal app and the row shows in the Host bell) plus
--      business.stay_reconciliation_attention (conductor review: the old
--      stay_reconciliation_attention went to Explorer).
--   2. issue_4931_enqueue_host_spell: groups a busy spell into one notice per
--      person per chat or listing (count, latest item, up to 3 first names),
--      with a cooldown after each send (O3). Service role and definer code only.
--   3. issue_4931_rsvp_host_notice (trigger on event_rsvps): new RSVP, RSVP to
--      approve and RSVP cancelled for owner, admins and event managers (O4,
--      finance never). A host's own change notifies no one. Never blocks the RSVP.
--   4. issue_4931_enqueue_free_ticket_notice: the free-ticket rail's notice.
--   5. issue_4931_orders_missing_host_notice: the 10-minute backstop that
--      reconcile-stuck-checkouts reads every run (F-9; covers webhook-only
--      orders). Door sales never notify (O2).
--   6. issue_1389_enqueue_stay_event, replaced from its installed body
--      (20281203084490): the team's request / attention notices are business.*
--      and confirmed stays also tell the team (F-8). Guest legs unchanged.
--
-- No backfill, no guard over existing rows, no column or status change on
-- notification_outbox, claim_notification_outbox unchanged. Read-only probe
-- (run on a local replay first; production only with Seth's go, aggregates
-- only). The two indexes are small: the outbox held 14,715 rows / 13 MB on
-- 16 Dec 2026.
--
--   SELECT key, active, default_channels FROM notification_categories
--    WHERE key LIKE 'business.rsvp%' OR key LIKE '%stay%';
--   SELECT count(*), pg_size_pretty(pg_total_relation_size('public.notification_outbox'))
--     FROM notification_outbox;
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conrelid IN ('public.event_rsvps'::regclass, 'public.brand_team_members'::regclass)
--      AND contype = 'c';
--   SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.event_rsvps'::regclass AND NOT tgisinternal;
--   SELECT polname, polcmd FROM pg_policy WHERE polrelid = 'public.conversation_participants'::regclass;
--   SELECT (door_payment_method IS NOT NULL) door, count(*) FROM orders o
--    WHERE created_at > now() - '30 days'::interval AND total_cents > 0
--      AND NOT EXISTS (SELECT 1 FROM notifications n
--                       WHERE n.type = 'business.order_paid' AND n.related_id = o.id::text)
--    GROUP BY 1;
--   SELECT c.linked_entity_type, count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id
--    WHERE c.linked_entity_type IN ('event', 'trip') AND m.created_at > now() - '30 days'::interval
--    GROUP BY 1;
--   SELECT count(*) FROM pg_proc WHERE proname LIKE 'issue_4931_%host%';   -- expect 0 before apply

-- ── 1. Categories ────────────────────────────────────────────────────────────
INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode) VALUES
  ('business.brand_guest_message', 'Messages', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.rsvp_new', 'Guests', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.rsvp_approval_requested', 'Guests', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.rsvp_cancelled', 'Guests', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.free_ticket_claimed', 'Sales', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.stay_request_received', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once'),
  ('business.stay_booking_confirmed', 'Bookings', true, 'normal', ARRAY['inapp','push'], 'reach_once'),
  ('business.stay_reconciliation_attention', 'Bookings', true, 'high', ARRAY['inapp','push'], 'reach_once')
ON CONFLICT (key) DO UPDATE
  SET section = EXCLUDED.section, default_channels = EXCLUDED.default_channels, active = true;

-- ── Spell indexes (partial, small) ───────────────────────────────────────────
CREATE INDEX IF NOT EXISTS notification_outbox_spell_open_idx
  ON public.notification_outbox (user_id, notification_group_key)
  WHERE notification_group_key IS NOT NULL AND status IN ('pending', 'retry_wait');
CREATE INDEX IF NOT EXISTS notification_outbox_spell_last_idx
  ON public.notification_outbox (user_id, notification_group_key, processed_at DESC)
  WHERE notification_group_key IS NOT NULL;

-- ── 2. The spell ─────────────────────────────────────────────────────────────
-- I-4931-HOST-SPELL-TEAM-ONLY: a spell row goes only to an accepted, not
-- removed member of the brand it names, and only for the grouped team types.
CREATE OR REPLACE FUNCTION public.issue_4931_enqueue_host_spell(
  p_category text,
  p_user uuid,
  p_brand uuid,
  p_group_key text,
  p_item jsonb,
  p_cooldown interval
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_open public.notification_outbox%ROWTYPE;
  v_name text := NULLIF(btrim(COALESCE(p_item->>'name', '')), '');
  v_names jsonb;
  v_last timestamptz;
  v_due timestamptz;
  v_id uuid;
BEGIN
  IF p_category NOT IN (
    'business.brand_guest_message', 'business.rsvp_new',
    'business.rsvp_approval_requested', 'business.rsvp_cancelled',
    'business.free_ticket_claimed'
  ) THEN
    RAISE EXCEPTION 'issue_4931_spell_category_not_allowed' USING ERRCODE = '22023';
  END IF;
  IF p_user IS NULL OR p_brand IS NULL OR NULLIF(btrim(COALESCE(p_group_key, '')), '') IS NULL
     OR p_cooldown IS NULL OR p_cooldown < interval '0' OR jsonb_typeof(COALESCE(p_item, 'null'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'issue_4931_spell_bad_input' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.brand_team_members m
     WHERE m.brand_id = p_brand AND m.user_id = p_user
       AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'issue_4931_spell_not_team' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_user::text || p_group_key));

  SELECT * INTO v_open
    FROM public.notification_outbox o
   WHERE o.user_id = p_user AND o.notification_group_key = p_group_key
     AND o.category_key = p_category AND o.status IN ('pending', 'retry_wait')
   ORDER BY o.created_at DESC
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    v_names := CASE WHEN jsonb_typeof(v_open.payload->'names') = 'array'
                    THEN v_open.payload->'names' ELSE '[]'::jsonb END;
    IF v_name IS NOT NULL AND NOT (v_names ? v_name) AND jsonb_array_length(v_names) < 3 THEN
      v_names := v_names || to_jsonb(v_name);
    END IF;
    UPDATE public.notification_outbox o
       SET payload = o.payload || jsonb_build_object(
             'count', COALESCE((o.payload->>'count')::int, 1) + 1,
             'latest', p_item,
             'names', v_names)
     WHERE o.id = v_open.id AND o.status IN ('pending', 'retry_wait')
    RETURNING o.id INTO v_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
  END IF;

  -- The last notice for this person and key that left the open state. One
  -- still being sent counts as sent now.
  SELECT CASE WHEN o.status = 'processing' THEN now()
              ELSE COALESCE(o.processed_at, o.created_at) END
    INTO v_last
    FROM public.notification_outbox o
   WHERE o.user_id = p_user AND o.notification_group_key = p_group_key
     AND o.category_key = p_category AND o.status NOT IN ('pending', 'retry_wait')
   ORDER BY 1 DESC
   LIMIT 1;
  v_due := v_last + p_cooldown;

  INSERT INTO public.notification_outbox (
    category_key, user_id, contact, brand_id, payload, idempotency_key,
    country_code, notification_group_key, status, next_attempt_at
  ) VALUES (
    p_category, p_user, NULL, p_brand,
    (p_item - 'name' - 'preview') || jsonb_build_object(
      'count', 1,
      'latest', p_item,
      'names', CASE WHEN v_name IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_name) END),
    p_category || ':' || p_group_key || ':' || p_user::text || ':' ||
      floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text || ':' ||
      left(gen_random_uuid()::text, 8),
    NULL, p_group_key,
    CASE WHEN v_due IS NULL OR v_due <= now() THEN 'pending' ELSE 'retry_wait' END,
    CASE WHEN v_due IS NULL OR v_due <= now() THEN NULL ELSE v_due END
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4931_enqueue_host_spell(text, uuid, uuid, text, jsonb, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4931_enqueue_host_spell(text, uuid, uuid, text, jsonb, interval) TO service_role;
COMMENT ON FUNCTION public.issue_4931_enqueue_host_spell(text, uuid, uuid, text, jsonb, interval) IS
  '#4931 §5.1: one grouped Host notice per person and key; merges into the open row, '
  'else waits out the cooldown after the last send. Team members of p_brand only.';

-- Recipients of the RSVP and free-ticket notices (O4: never finance).
CREATE OR REPLACE FUNCTION public.issue_4931_listing_notice_recipients(p_brand uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT DISTINCT m.user_id
    FROM public.brand_team_members m
   WHERE m.brand_id = p_brand
     AND m.accepted_at IS NOT NULL
     AND m.removed_at IS NULL
     AND m.role IN ('brand_owner', 'brand_admin', 'event_manager');
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_listing_notice_recipients(uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. RSVPs ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4931_rsvp_host_notice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_event record;
  v_category text;
  v_cooldown interval;
  v_actor uuid := auth.uid();
  v_user uuid;
  v_item jsonb;
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.approval_status = 'pending' THEN
        v_category := 'business.rsvp_approval_requested';
      ELSIF NEW.rsvp_status = 'going' AND NEW.approval_status = 'approved' THEN
        v_category := 'business.rsvp_new';
      END IF;
    ELSE
      IF NEW.approval_status = 'pending' AND OLD.approval_status IS DISTINCT FROM 'pending' THEN
        v_category := 'business.rsvp_approval_requested';
      ELSIF NEW.rsvp_status = 'going' AND OLD.rsvp_status IS DISTINCT FROM 'going'
            AND NEW.approval_status = 'approved' THEN
        v_category := 'business.rsvp_new';
      ELSIF NEW.rsvp_status = 'not_going'
            AND OLD.rsvp_status IN ('going', 'maybe', 'waitlisted')
            AND NEW.approval_status <> 'denied' THEN
        v_category := 'business.rsvp_cancelled';
      END IF;
    END IF;
    IF v_category IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT e.id, e.brand_id, e.title INTO v_event
      FROM public.events e
     WHERE e.id = NEW.event_id AND e.deleted_at IS NULL;
    IF NOT FOUND OR v_event.brand_id IS NULL THEN
      RETURN NULL;
    END IF;
    -- A change made by the brand's own team (adding, approving, removing a
    -- guest, or their own RSVP) notifies no one.
    IF v_actor IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.brand_team_members m
       WHERE m.brand_id = v_event.brand_id AND m.user_id = v_actor
         AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
    ) THEN
      RETURN NULL;
    END IF;

    v_cooldown := CASE v_category WHEN 'business.rsvp_approval_requested'
                    THEN interval '5 minutes' ELSE interval '10 minutes' END;
    -- First name only: never the guest's phone, email or surname.
    v_item := jsonb_build_object(
      'name', NULLIF(split_part(btrim(COALESCE(NEW.guest_name, '')), ' ', 1), ''),
      'rsvp_id', NEW.id,
      'event_id', v_event.id,
      'event_title', v_event.title,
      'event_kind', 'rsvp',
      'deep_link', 'mingla-business://rsvp/' || v_event.id || '/guests');
    FOR v_user IN SELECT public.issue_4931_listing_notice_recipients(v_event.brand_id) LOOP
      PERFORM public.issue_4931_enqueue_host_spell(
        v_category, v_user, v_event.brand_id, 'rsvp:' || v_event.id, v_item, v_cooldown);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4931_rsvp_host_notice failed for rsvp %: % (%)', NEW.id, SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_rsvp_host_notice() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4931_rsvp_host_notice ON public.event_rsvps;
CREATE TRIGGER issue_4931_rsvp_host_notice
  AFTER INSERT OR UPDATE OF rsvp_status, approval_status ON public.event_rsvps
  FOR EACH ROW EXECUTE FUNCTION public.issue_4931_rsvp_host_notice();

-- ── 4. Free tickets ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4931_enqueue_free_ticket_notice(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order record;
  v_user uuid;
  v_item jsonb;
  v_link text;
  v_sent integer := 0;
BEGIN
  SELECT o.id, o.total_cents, o.buyer_name, o.door_payment_method, o.is_door_sale, o.source,
         e.id AS event_id, e.brand_id, e.title, e.event_type
    INTO v_order
    FROM public.orders o JOIN public.events e ON e.id = o.event_id
   WHERE o.id = p_order_id;
  IF NOT FOUND OR v_order.brand_id IS NULL OR COALESCE(v_order.total_cents, 0) <> 0
     OR v_order.door_payment_method IS NOT NULL OR COALESCE(v_order.is_door_sale, false)
     OR v_order.source IS NOT DISTINCT FROM 'comp' THEN
    RETURN 0;
  END IF;
  v_link := 'mingla-business://' || CASE v_order.event_type
      WHEN 'experience' THEN 'experience/' || v_order.event_id
      WHEN 'trip' THEN 'trip/' || v_order.event_id
      ELSE 'event/' || v_order.event_id || '/guests' END;
  v_item := jsonb_build_object(
    'name', NULLIF(split_part(btrim(COALESCE(v_order.buyer_name, '')), ' ', 1), ''),
    'order_id', v_order.id,
    'event_id', v_order.event_id,
    'event_title', v_order.title,
    'event_kind', v_order.event_type,
    'deep_link', v_link);
  FOR v_user IN SELECT public.issue_4931_listing_notice_recipients(v_order.brand_id) LOOP
    PERFORM public.issue_4931_enqueue_host_spell(
      'business.free_ticket_claimed', v_user, v_order.brand_id,
      'free:' || v_order.event_id, v_item, interval '10 minutes');
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_enqueue_free_ticket_notice(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4931_enqueue_free_ticket_notice(uuid) TO service_role;

-- ── 5. The 10-minute backstop (F-9) ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4931_orders_missing_host_notice(
  p_since timestamptz DEFAULT now() - interval '6 hours',
  p_limit integer DEFAULT 25
)
RETURNS TABLE (order_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- plpgsql, not sql: the body is checked when it runs, so the filtered
  -- pre-#1931 replay lane (which skips the migration adding
  -- orders.door_payment_method) can still create it.
  RETURN QUERY
  SELECT o.id
    FROM public.orders o
    JOIN public.events e ON e.id = o.event_id
   WHERE o.created_at >= GREATEST(p_since, now() - interval '6 hours')
     AND o.created_at <= now() - interval '10 minutes'
     AND o.total_cents > 0
     AND o.payment_status IN ('paid', 'partial_refund')
     AND o.door_payment_method IS NULL
     AND NOT COALESCE(o.is_door_sale, false)
     AND o.source IS DISTINCT FROM 'comp'
     AND e.brand_id IS NOT NULL
     -- A brand with no one to tell would hold a batch slot forever.
     AND EXISTS (
       SELECT 1 FROM public.brand_team_members m
        WHERE m.brand_id = e.brand_id AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
          AND m.role IN ('brand_owner', 'brand_admin', 'finance_manager'))
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications n
        WHERE n.related_id = o.id::text AND n.type = 'business.order_paid')
   ORDER BY o.created_at
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 0), 100);
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4931_orders_missing_host_notice(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4931_orders_missing_host_notice(timestamptz, integer) TO service_role;

-- ── 6. Stays (F-8): replaced from the installed body ─────────────────────────
CREATE OR REPLACE FUNCTION public.issue_1389_enqueue_stay_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_group public.stay_reservation_groups%ROWTYPE;
  v_category text;
  v_staff_event boolean := false;
  v_payload jsonb;
  v_recipient record;
  -- #1529 — the normalised E.164 handset for the SMS legs (producers I and K).
  v_phone_e164 text;
  -- #4931 F-8: the team's Host-app category (business.* routes to Host).
  v_host_category text;
  v_host_link text;
BEGIN
  -- #4490: a venue offer booking has its own categories and flag.
  SELECT * INTO v_group
  FROM public.stay_reservation_groups
  WHERE id = NEW.group_id;
  IF FOUND AND v_group.offer_kind IS NOT NULL THEN
    PERFORM public.issue_4490_enqueue_offer_event(NEW, v_group);
    RETURN NEW;
  END IF;
  IF NOT public.issue_1389_flag_enabled('STAY_NOTIFICATIONS') THEN
    RETURN NEW;
  END IF;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  v_category := CASE NEW.event_type
    WHEN 'stay_request_submitted' THEN 'stay_request_received'
    WHEN 'stay_request_approved' THEN 'stay_payment_required'
    WHEN 'stay_request_declined' THEN 'stay_request_declined'
    WHEN 'stay_reservation_confirmed' THEN 'stay_reservation_confirmed'
    WHEN 'stay_reservation_cancelled' THEN 'stay_reservation_cancelled'
    WHEN 'stay_refund_succeeded' THEN 'stay_refund_state'
    WHEN 'stay_refund_attention_required'
      THEN 'stay_reconciliation_attention'
    WHEN 'stay_payment_late_refund_due'
      THEN 'stay_reconciliation_attention'
    ELSE NULL
  END;
  IF v_category IS NULL THEN
    RETURN NEW;
  END IF;
  v_staff_event := NEW.event_type IN (
    'stay_request_submitted',
    'stay_refund_attention_required',
    'stay_payment_late_refund_due'
  );
  v_host_category := CASE v_category
    WHEN 'stay_request_received' THEN 'business.stay_request_received'
    WHEN 'stay_reconciliation_attention'
      THEN 'business.stay_reconciliation_attention'
    ELSE NULL
  END;
  v_host_link := 'mingla-business://venue/' || v_group.venue_id || '/requests';
  v_payload := jsonb_build_object(
    'stay_group_id', v_group.id,
    'public_reference', v_group.public_reference,
    'venue_id', v_group.venue_id,
    'amount_cents', COALESCE(
      (NEW.safe_metadata->>'amountMinor')::bigint,
      v_group.total_minor
    ),
    'currency', v_group.currency_code,
    'payment_deadline', v_group.payment_deadline,
    'request_deadline', v_group.request_deadline,
    'title', CASE
      WHEN v_staff_event THEN 'Stay reservation needs attention'
      ELSE 'Your Stay reservation'
    END,
    'body', CASE NEW.event_type
      WHEN 'stay_request_submitted'
        THEN 'A guest submitted a Stay reservation request.'
      WHEN 'stay_request_approved'
        THEN 'Your Stay request was approved. Complete payment before the deadline.'
      WHEN 'stay_request_declined'
        THEN 'The property declined your Stay reservation request.'
      WHEN 'stay_reservation_confirmed'
        THEN 'Your Rooms and Places are confirmed.'
      WHEN 'stay_reservation_cancelled'
        THEN 'Your selected Rooms and Places were cancelled.'
      WHEN 'stay_refund_succeeded'
        THEN 'Your Stay refund has been issued.'
      ELSE 'A Stay payment or refund needs review.'
    END
  ) || NEW.safe_metadata;
  IF v_staff_event THEN
    FOR v_recipient IN
      SELECT DISTINCT recipient.user_id, user_row.email, user_row.phone
      FROM (
        SELECT brand.account_id AS user_id
        FROM public.brands brand
        WHERE brand.id = v_group.brand_id
        UNION
        SELECT member.user_id
        FROM public.brand_team_members member
        WHERE member.brand_id = v_group.brand_id
          AND member.accepted_at IS NOT NULL
          AND member.removed_at IS NULL
          AND member.role IN (
            'brand_owner', 'brand_admin',
            'event_manager', 'finance_manager'
          )
      ) recipient
      JOIN auth.users user_row ON user_row.id = recipient.user_id
    LOOP
      -- #4931 F-8 — staff Host leg: push + bell in the Host app.
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code
      ) VALUES (
        v_host_category, v_recipient.user_id, NULL, v_group.brand_id,
        v_payload || jsonb_build_object('deep_link', v_host_link),
        'stay:' || NEW.id || ':' || v_host_category || ':user:' ||
          v_recipient.user_id,
        NULL
      ) ON CONFLICT (idempotency_key) DO NOTHING;
      -- Producer H — staff EMAIL leg. Country underivable from an email.
      -- #4931 F-8: email only (no user), so the old type no longer reaches
      -- the team's Explorer app or inbox.
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code
      ) VALUES (
        v_category, NULL, lower(v_recipient.email),
        v_group.brand_id, v_payload,
        'stay:' || NEW.id || ':' || v_category || ':user:' ||
          v_recipient.user_id,
        NULL
      ) ON CONFLICT (idempotency_key) DO NOTHING;
      -- Producer I — staff SMS leg. #1529: normalise FIRST, then gate on the
      -- normalised value, so an unnormalisable phone yields no row at all.
      v_phone_e164 := public.mingla_e164_normalize(v_recipient.phone);
      IF v_phone_e164 IS NOT NULL THEN
        INSERT INTO public.notification_outbox (
          category_key, user_id, contact, brand_id, payload, idempotency_key,
          country_code
        ) VALUES (
          v_category, NULL, v_phone_e164, v_group.brand_id,
          v_payload || jsonb_build_object('channel_hint', 'sms'),
          'stay:' || NEW.id || ':' || v_category || ':sms:' ||
            v_recipient.user_id,
          public.mingla_e164_country(v_phone_e164)
        ) ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    END LOOP;
  ELSE
    SELECT
      v_group.user_id AS user_id,
      COALESCE(
        NULLIF(v_group.guest_snapshot->>'email', ''),
        user_row.email
      ) AS email,
      COALESCE(
        NULLIF(v_group.guest_snapshot->>'phone', ''),
        user_row.phone
      ) AS phone
    INTO v_recipient
    FROM auth.users user_row
    WHERE user_row.id = v_group.user_id;
    -- Producer J — guest EMAIL leg. Country underivable from an email.
    IF v_group.user_id IS NOT NULL OR v_recipient.email IS NOT NULL THEN
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code
      ) VALUES (
        v_category, v_group.user_id, lower(v_recipient.email),
        v_group.brand_id, v_payload,
        'stay:' || NEW.id || ':' || v_category || ':guest',
        NULL
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    -- Producer K — guest SMS leg. #1529: normalise FIRST, gate on the
    -- normalised value (see producer I).
    v_phone_e164 := public.mingla_e164_normalize(v_recipient.phone);
    IF v_phone_e164 IS NOT NULL THEN
      INSERT INTO public.notification_outbox (
        category_key, user_id, contact, brand_id, payload, idempotency_key,
        country_code
      ) VALUES (
        v_category, NULL, v_phone_e164, v_group.brand_id,
        v_payload || jsonb_build_object('channel_hint', 'sms'),
        'stay:' || NEW.id || ':' || v_category || ':guest-sms',
        public.mingla_e164_country(v_phone_e164)
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    -- #4931 F-8 — a confirmed stay (instant included) also tells the team in
    -- Host: owner, admins and event managers (not finance).
    IF NEW.event_type = 'stay_reservation_confirmed' THEN
      FOR v_recipient IN
        SELECT DISTINCT member.user_id
        FROM public.brand_team_members member
        WHERE member.brand_id = v_group.brand_id
          AND member.accepted_at IS NOT NULL
          AND member.removed_at IS NULL
          AND member.role IN ('brand_owner', 'brand_admin', 'event_manager')
      LOOP
        INSERT INTO public.notification_outbox (
          category_key, user_id, contact, brand_id, payload, idempotency_key,
          country_code
        ) VALUES (
          'business.stay_booking_confirmed', v_recipient.user_id, NULL,
          v_group.brand_id,
          v_payload || jsonb_build_object('deep_link', v_host_link),
          'stay:' || NEW.id || ':business.stay_booking_confirmed:user:' ||
            v_recipient.user_id,
          NULL
        ) ON CONFLICT (idempotency_key) DO NOTHING;
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_1389_enqueue_stay_event() FROM PUBLIC, anon, authenticated;
