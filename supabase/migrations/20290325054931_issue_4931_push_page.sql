-- #4931: what Admin's Push page reads and changes.
--
-- Every function here answers active Admin owners and admins only (is_admin_user), and checks it first.
-- A number is null when nothing was recorded, and 0 only when it was recorded and is really zero.
-- The schedule works out times and people with the functions the senders use (push_event_time_v1,
-- host_moment_event_day_people_v1 and the two beside it), so it cannot show a time they would not use.
--
-- Down path: drop the functions and indexes named below. Nothing else uses them.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- What custom alerts will look new starts up by, and what the numbers below are counted by.
CREATE INDEX IF NOT EXISTS brands_created_at_4931_idx ON public.brands (created_at);
CREATE INDEX IF NOT EXISTS saved_card_created_at_4931_idx ON public.saved_card (created_at);
CREATE INDEX IF NOT EXISTS orders_confirmed_at_4931_idx ON public.orders (confirmed_at) WHERE confirmed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS tickets_used_at_4931_idx ON public.tickets (used_at) WHERE used_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_campaign_4931_idx ON public.notifications ((data->>'campaign_id')) WHERE (data->>'campaign_id') IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_outbox_campaign_4931_idx ON public.notification_outbox ((payload->>'campaign_id')) WHERE (payload->>'campaign_id') IS NOT NULL;
CREATE INDEX IF NOT EXISTS push_messages_notification_4931_idx ON public.push_messages (notification_id) WHERE notification_id IS NOT NULL;

CREATE FUNCTION private.admin_push_only_v1() RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT COALESCE(public.is_admin_user(), false) THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
END $$;

-- 1. Alerts -----------------------------------------------------------------------------------------

CREATE FUNCTION private.push_time_label_v1(p_time text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_time = 'before_doors' THEN '2 hours before doors' ELSE to_char(p_time::time, 'FMHH12:MI AM') END
$$;

-- The last 30 days of every kind, counted once for the whole page.
CREATE FUNCTION private.push_kind_counts_v1(p_kinds text[] DEFAULT NULL)
RETURNS TABLE (kind text, saved bigint, saved_30d bigint, opened_30d bigint, reached bigint, people bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE(n.type, m.kind), n.saved, n.saved_30d, n.opened_30d, m.reached, m.people
    FROM (SELECT x.type, count(*) AS saved, count(*) FILTER (WHERE x.created_at > now() - interval '30 days') AS saved_30d,
                 count(*) FILTER (WHERE x.created_at > now() - interval '30 days' AND (x.is_read OR x.read_at IS NOT NULL OR x.push_clicked)) AS opened_30d
            FROM public.notifications x WHERE p_kinds IS NULL OR x.type = ANY (p_kinds) GROUP BY x.type) n
    FULL JOIN (SELECT p.kind, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.push_jobs j WHERE j.message_id = p.id AND j.state = 'accepted')) AS reached,
                      count(*) AS people
                 FROM public.push_messages p
                WHERE p.created_at > now() - interval '30 days' AND (p_kinds IS NULL OR p.kind = ANY (p_kinds)) GROUP BY p.kind) m ON m.kind = n.type
$$;

CREATE FUNCTION private.push_alert_released_v1(p_moment text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_moment IS NULL OR EXISTS (SELECT 1 FROM public.push_moments m WHERE m.moment = p_moment AND m.enabled)
$$;

CREATE FUNCTION private.push_alert_json_v1(a public.push_alerts, p_counts jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', a.id, 'name', a.name, 'group', a.grp, 'audience', a.audience, 'kinds', to_jsonb(a.kinds),
    'goes', a.goes, 'opens', a.opens,
    'words', (SELECT jsonb_agg(CASE WHEN w ? 'fixed' THEN jsonb_build_object('variant', w->'outcome', 'label', w->'label', 'fixed', w->'fixed')
        ELSE jsonb_build_object('variant', w->'outcome', 'label', w->'label',
          'original', jsonb_build_object('title', w->'title', 'body', w->'body'),
          'title', COALESCE(a.edits->(w->>'outcome')->'title', w->'title'), 'body', COALESCE(a.edits->(w->>'outcome')->'body', w->'body'),
          'edited', a.edits ? (w->>'outcome'), 'details', w->'details', 'translated', to_jsonb(a.translated)) END ORDER BY n)
      FROM jsonb_array_elements(a.originals) WITH ORDINALITY x(w, n)),
    'words_fixed', a.fixed_reason, 'sound', a.sound, 'original_sound', a.original_sound,
    'on', a.is_on, 'always_on', a.always_on, 'released', private.push_alert_released_v1(a.moment),
    'time', CASE WHEN a.send_time IS NOT NULL THEN jsonb_build_object('value', a.send_time, 'label', private.push_time_label_v1(a.send_time),
      'original', a.original_time, 'zone', a.time_zone,
      'options', (SELECT jsonb_agg(jsonb_build_object('value', o, 'label', private.push_time_label_v1(o)) ORDER BY n)
        FROM unnest(a.time_options) WITH ORDINALITY y(o, n))) END,
    'revision', a.revision, 'updated_at', a.updated_at, 'updated_by_name', public.issue_4383_person_label(a.updated_by))
  || COALESCE((SELECT jsonb_build_object(
       'sent_30d', CASE WHEN sum((c->>'saved')::bigint) > 0 THEN COALESCE(sum((c->>'saved_30d')::bigint), 0) END,
       'phone', CASE WHEN sum((c->>'people')::bigint) > 0 THEN jsonb_build_object('accepted', sum((c->>'reached')::bigint), 'people', sum((c->>'people')::bigint)) END,
       'opened_30d', CASE WHEN sum((c->>'saved')::bigint) > 0 THEN COALESCE(sum((c->>'opened_30d')::bigint), 0) END)
     FROM jsonb_array_elements(p_counts) c WHERE c->>'kind' = ANY (a.kinds)),
     '{"sent_30d": null, "phone": null, "opened_30d": null}'::jsonb)
$$;

CREATE FUNCTION public.admin_push_alerts_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_counts jsonb;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') INTO v_counts FROM private.push_kind_counts_v1() c;
  RETURN jsonb_build_object(
    'groups', '["Sales and guests","Event day","Money","Messages","Growth","Explorers","Mingla team"]'::jsonb,
    'alerts', (SELECT jsonb_agg(private.push_alert_json_v1(a, v_counts) ORDER BY a.sort) FROM public.push_alerts a),
    'custom', '[]'::jsonb);
END $$;

-- How many letters apart two names are, to suggest the detail someone meant.
CREATE FUNCTION private.push_letters_apart_v1(a text, b text) RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_was integer[] := ARRAY(SELECT generate_series(0, length(b))); v_row integer[];
BEGIN
  FOR i IN 1..length(a) LOOP
    v_row := ARRAY[i];
    FOR j IN 1..length(b) LOOP
      v_row := v_row || LEAST(v_row[j] + 1, v_was[j + 1] + 1, v_was[j] + (substr(a, i, 1) <> substr(b, j, 1))::integer);
    END LOOP;
    v_was := v_row;
  END LOOP;
  RETURN v_was[length(b) + 1];
END $$;

-- The one check of words the team typed, for Save and Test to me. Gives them back trimmed.
CREATE FUNCTION private.push_words_checked_v1(a public.push_alerts, p_variant text, p_title text, p_body text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_word jsonb;
  v_title text := btrim(COALESCE(p_title, ''), E' \t\r\n');
  v_body text := btrim(COALESCE(p_body, ''), E' \t\r\n');
  v_bad record;
BEGIN
  IF a.originals IS NULL THEN RAISE EXCEPTION 'words_fixed' USING ERRCODE = '22023', DETAIL = a.fixed_reason; END IF;
  SELECT w INTO v_word FROM jsonb_array_elements(a.originals) w WHERE w->>'outcome' = p_variant;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown_variant' USING ERRCODE = '22023', DETAIL = COALESCE(p_variant, ''); END IF;
  IF v_word ? 'fixed' THEN RAISE EXCEPTION 'words_fixed' USING ERRCODE = '22023', DETAIL = v_word->>'fixed'; END IF;
  IF v_title = '' THEN RAISE EXCEPTION 'title_required' USING ERRCODE = '22023', DETAIL = p_variant; END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'message_required' USING ERRCODE = '22023', DETAIL = p_variant; END IF;
  IF char_length(v_title) > 65 THEN RAISE EXCEPTION 'title_too_long' USING ERRCODE = '22023', DETAIL = p_variant; END IF;
  IF char_length(v_body) > 300 THEN RAISE EXCEPTION 'message_too_long' USING ERRCODE = '22023', DETAIL = p_variant; END IF;
  -- A name it does not know, or a bracket on its own, which would show on someone's phone as typed.
  SELECT f.field, d.name INTO v_bad
    FROM (VALUES (1, 'title', v_title), (2, 'body', v_body)) f(n, field, words)
    CROSS JOIN LATERAL (
      SELECT x AS name FROM private.push_details_in_v1(f.words) x
       WHERE NOT v_word->'details' @> jsonb_build_array(jsonb_build_object('name', x))
      UNION ALL SELECT '' WHERE regexp_replace(f.words, '\{[^{}]+\}', '', 'g') ~ '[{}]') d
   ORDER BY f.n, d.name LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'unknown_detail' USING ERRCODE = '22023', DETAIL = jsonb_build_object('variant', p_variant, 'field', v_bad.field,
      'detail', v_bad.name, 'closest', (SELECT d->>'name' FROM jsonb_array_elements(v_word->'details') d
        WHERE private.push_letters_apart_v1(lower(v_bad.name), lower(d->>'name')) <= GREATEST(1, length(d->>'name') / 2)
        ORDER BY private.push_letters_apart_v1(lower(v_bad.name), lower(d->>'name')), d->>'name' LIMIT 1))::text;
  END IF;
  RETURN jsonb_build_object('title', v_title, 'body', v_body);
END $$;

CREATE FUNCTION public.admin_push_alert_save_v1(p_id text, p_revision integer, p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_was public.push_alerts%ROWTYPE;
  v public.push_alerts%ROWTYPE;
  w record;
  v_words jsonb;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT * INTO v_was FROM public.push_alerts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'alert_not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_revision IS DISTINCT FROM v_was.revision THEN RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) k WHERE k NOT IN ('words', 'sound', 'on', 'send_time')) THEN
    RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023';
  END IF;
  v := v_was;
  IF p_changes ? 'words' THEN
    IF jsonb_typeof(p_changes->'words') <> 'object' THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;
    FOR w IN SELECT key, value FROM jsonb_each(p_changes->'words') LOOP
      IF w.value = 'null'::jsonb THEN
        v.edits := v.edits - w.key;
      ELSE
        v_words := private.push_words_checked_v1(v_was, w.key, w.value->>'title', w.value->>'body');
        -- Typed back to the original: not an edit.
        v.edits := CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_was.originals) o
              WHERE o->>'outcome' = w.key AND o @> v_words) THEN v.edits - w.key ELSE v.edits || jsonb_build_object(w.key, v_words) END;
      END IF;
    END LOOP;
  END IF;
  IF p_changes ? 'sound' THEN
    v.sound := p_changes->>'sound';
    IF v.sound IS NULL OR v.sound NOT IN ('sound', 'quiet', 'list') OR (v.original_sound = 'list' AND v.sound <> 'list') THEN
      RAISE EXCEPTION 'invalid_sound' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_changes ? 'on' THEN
    IF jsonb_typeof(p_changes->'on') <> 'boolean' THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;
    IF NOT private.push_alert_released_v1(v_was.moment) THEN RAISE EXCEPTION 'not_released' USING ERRCODE = '22023'; END IF;
    v.is_on := (p_changes->>'on')::boolean;
    IF v.is_on AND NOT v_was.is_on THEN v.switched_on_at := now(); END IF;
  END IF;
  IF v.always_on AND (NOT v.is_on OR v.sound = 'list') THEN RAISE EXCEPTION 'always_on' USING ERRCODE = '22023'; END IF;
  IF p_changes ? 'send_time' THEN
    v.send_time := p_changes->>'send_time';
    IF v.time_options IS NULL OR v.send_time IS NULL OR NOT v.send_time = ANY (v.time_options) THEN
      RAISE EXCEPTION 'invalid_time' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.push_alerts a SET edits = v.edits, sound = v.sound, is_on = v.is_on, switched_on_at = v.switched_on_at, send_time = v.send_time,
         revision = a.revision + 1, updated_at = now(), updated_by = auth.uid()
   WHERE a.id = p_id RETURNING * INTO v;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, metadata)
  SELECT auth.uid(), 'update_alert', 'push_alert', jsonb_build_object('alert', p_id, 'changed', COALESCE(jsonb_object_agg(k,
      jsonb_build_object('before', to_jsonb(v_was)->k, 'after', to_jsonb(v)->k)) FILTER (WHERE to_jsonb(v)->k IS DISTINCT FROM to_jsonb(v_was)->k), '{}'))
    FROM unnest(ARRAY['edits', 'sound', 'is_on', 'send_time']) k;
  RETURN private.push_alert_json_v1(v, (SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') FROM private.push_kind_counts_v1(v.kinds) c));
END $$;

-- The event dates one timed alert goes for, with its own moment and how many people it would reach.
CREATE FUNCTION private.push_alert_events_v1(p_alert text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (event_date_id uuid, event_id uuid, title text, brand_name text, at timestamptz, people integer, skipped boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.id, x.event_id, x.title, x.name, x.t, x.n, EXISTS (SELECT 1 FROM public.push_alert_skips s WHERE s.alert_id = p_alert AND s.event_date_id = x.id)
    FROM (
      SELECT d.id, d.event_id, COALESCE(NULLIF(btrim(d.override_title), ''), NULLIF(btrim(e.title), ''), 'Your event') AS title, b.name,
             public.push_event_time_v1(p_alert, CASE WHEN p_alert = 'business.morning_after' THEN d.end_at ELSE d.start_at END,
               public.host_moment_zone_v1(d.timezone, e.timezone)) AS t,
             CASE p_alert
               WHEN 'business.event_day' THEN (SELECT count(*) FROM public.host_moment_event_day_people_v1(e.brand_id))
               WHEN 'business.door_duty' THEN (SELECT count(*) FROM public.host_moment_door_people_v1(e.brand_id, e.id))
               ELSE (SELECT count(*) FROM public.host_moment_morning_after_people_v1(e.brand_id)) END::integer AS n
        FROM public.event_dates d JOIN public.events e ON e.id = d.event_id JOIN public.brands b ON b.id = e.brand_id
       WHERE d.status = 'active' AND e.event_type IN ('event', 'rsvp') AND e.deleted_at IS NULL
         AND CASE WHEN p_alert = 'business.morning_after' THEN e.status IN ('scheduled', 'live', 'ended') AND d.end_at > p_from - interval '37 hours' AND d.end_at <= p_to
                  ELSE e.status IN ('scheduled', 'live') AND d.start_at > p_from AND d.start_at <= p_to + interval '17 hours' END) x
   WHERE x.t >= p_from AND x.t < p_to AND x.n > 0
$$;

CREATE FUNCTION public.admin_push_alert_skip_v1(p_id text, p_event_date_id uuid, p_skip boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_zone text; v_at timestamptz;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT a.time_zone INTO v_zone FROM public.push_alerts a WHERE a.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'alert_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_zone IS DISTINCT FROM 'event' THEN RAISE EXCEPTION 'not_timed' USING ERRCODE = '22023'; END IF;
  IF p_skip IS NULL THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;
  SELECT public.push_event_time_v1(p_id, CASE WHEN p_id = 'business.morning_after' THEN d.end_at ELSE d.start_at END, public.host_moment_zone_v1(d.timezone, e.timezone))
    INTO v_at FROM public.event_dates d JOIN public.events e ON e.id = d.event_id WHERE d.id = p_event_date_id AND e.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'event_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_at IS NULL OR v_at <= now() THEN RAISE EXCEPTION 'too_late' USING ERRCODE = '22023'; END IF;
  IF p_skip THEN
    INSERT INTO public.push_alert_skips (alert_id, event_date_id, skipped_by) VALUES (p_id, p_event_date_id, auth.uid()) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.push_alert_skips WHERE alert_id = p_id AND event_date_id = p_event_date_id;
  END IF;
  IF FOUND THEN
    INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (auth.uid(), CASE WHEN p_skip THEN 'skip_alert' ELSE 'put_back_alert' END, 'event_date', p_event_date_id, jsonb_build_object('alert', p_id));
  END IF;
  RETURN jsonb_build_object('skipped', p_skip);
END $$;

-- One to your own phone with the sample details. It is a Mingla update marked as a test, not the
-- alert's own kind, so it is in nobody's numbers.
CREATE FUNCTION public.admin_push_alert_test_v1(p_id text, p_variant text, p_title text DEFAULT NULL, p_body text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.push_alerts%ROWTYPE;
  v_word jsonb;
  v_words jsonb;
  v_samples jsonb;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT * INTO a FROM public.push_alerts WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'alert_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT w INTO v_word FROM jsonb_array_elements(a.originals) w WHERE w->>'outcome' = p_variant;
  IF a.originals IS NOT NULL AND v_word ? 'title' AND p_title IS NULL AND p_body IS NULL THEN
    -- What it says today, even where the original is longer than the page would let someone type.
    v_words := v_word || COALESCE(a.edits->p_variant, '{}');
  ELSE
    v_words := private.push_words_checked_v1(a, p_variant, p_title, p_body);
  END IF;
  SELECT COALESCE(jsonb_object_agg(d->>'name', d->>'sample'), '{}') INTO v_samples FROM jsonb_array_elements(v_word->'details') d;
  INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
  SELECT CASE a.audience WHEN 'Explorers' THEN 'mingla_updates' ELSE 'business.mingla_update' END, auth.uid(), NULL,
    jsonb_build_object('test', true, 'importance', 'important', 'title', 'Test: ' || private.push_fill_v1(v_words->>'title', v_samples),
      'body', private.push_fill_v1(v_words->>'body', v_samples),
      'deep_link', CASE a.audience WHEN 'Explorers' THEN 'mingla://home' ELSE 'mingla-business://(tabs)/home' END),
    'test:alert:' || p_id || ':' || auth.uid() || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'), 'pending'
  ON CONFLICT (idempotency_key) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'test_rate_limited' USING ERRCODE = 'P0001'; END IF;
  RETURN jsonb_build_object('queued', 1);
END $$;

-- 2. Pushes -----------------------------------------------------------------------------------------

-- What a sent push did. The same counts Announcements and Push showed before.
CREATE FUNCTION private.push_numbers_v1(p_campaign_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH q AS (
    SELECT count(*) AS n, count(*) FILTER (WHERE o.status = 'failed') AS failed,
           count(*) FILTER (WHERE o.status IN ('pending', 'processing', 'retry_wait')) AS waiting
      FROM public.notification_outbox o WHERE o.payload->>'campaign_id' = p_campaign_id::text
  ), r AS (
    SELECT n.id, (n.is_read OR n.read_at IS NOT NULL OR n.push_clicked) IS TRUE AS opened,
           bool_or(d.channel = 'inapp' AND d.status = 'delivered') AS listed,
           -- Our own sender knows what Apple and Google said. Before it, the last we heard is that it was sent.
           CASE WHEN EXISTS (SELECT 1 FROM public.push_messages m WHERE m.notification_id = n.id)
                THEN EXISTS (SELECT 1 FROM public.push_messages m JOIN public.push_jobs j ON j.message_id = m.id WHERE m.notification_id = n.id AND j.state = 'accepted')
                ELSE bool_or(d.channel = 'push' AND d.status IN ('sent', 'delivered')) FILTER (WHERE d.channel = 'push') END AS reached,
           bool_or(d.status IN ('sent', 'delivered')) FILTER (WHERE d.channel = 'email') AS emailed
      FROM public.notifications n LEFT JOIN public.notification_deliveries d ON d.notification_id = n.id
     WHERE n.data->>'campaign_id' = p_campaign_id::text GROUP BY n.id
  ), s AS (
    SELECT count(*) AS n, count(*) FILTER (WHERE listed) AS listed, count(*) FILTER (WHERE opened) AS opened,
           count(reached) AS pushed, count(*) FILTER (WHERE reached) AS reached, count(emailed) AS mailed, count(*) FILTER (WHERE emailed) AS emailed FROM r)
  SELECT jsonb_build_object(
    'in_list', CASE WHEN s.n > 0 THEN s.listed END, 'opened', CASE WHEN s.n > 0 THEN s.opened END,
    'on_phone', CASE WHEN s.pushed > 0 THEN s.reached END, 'emailed', CASE WHEN s.mailed > 0 THEN s.emailed END,
    'failed', CASE WHEN q.n > 0 THEN q.failed END, 'waiting', CASE WHEN q.n > 0 THEN q.waiting END) FROM q, s
$$;

-- A push as the page shows it. It counts as sending until the last person has it.
CREATE FUNCTION private.push_row_v1(p public.admin_push_campaigns)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.issue_4383_push_row(p) || CASE WHEN p.status = 'sent' AND EXISTS (SELECT 1 FROM public.notification_outbox o
      WHERE o.payload->>'campaign_id' = p.campaign_id::text AND o.status IN ('pending', 'processing', 'retry_wait')) THEN '{"status": "sending"}'::jsonb ELSE '{}'::jsonb END
$$;

CREATE FUNCTION public.admin_push_schedule_v1(p_days integer DEFAULT 7, p_zone text DEFAULT 'Africa/Lagos')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_now timestamptz := now();
  v_to timestamptz;
  v_pace integer := private.push_pace_v1();
  v_size jsonb := public.issue_4383_push_preview();
  v_pushes jsonb := '[]';
  v_alerts jsonb;
  v_free timestamptz;
  v_before jsonb;
  v_start timestamptz;
  v_end timestamptz;
  v_people integer;
  v_late boolean;
  p record;
BEGIN
  PERFORM private.admin_push_only_v1();
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 31 THEN RAISE EXCEPTION 'invalid_days' USING ERRCODE = '22023'; END IF;
  IF p_zone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = p_zone) THEN RAISE EXCEPTION 'invalid_timezone' USING ERRCODE = '22023'; END IF;
  v_to := (date_trunc('day', v_now AT TIME ZONE p_zone) + make_interval(days => p_days)) AT TIME ZONE p_zone;

  -- One queue: a push waits for the one before it.
  FOR p IN
    SELECT c AS row, c.id, c.title, x.last FROM public.admin_push_campaigns c
      CROSS JOIN LATERAL (SELECT max(o.next_attempt_at) AS last, count(*) AS n FROM public.notification_outbox o
         WHERE o.payload->>'campaign_id' = c.campaign_id::text AND o.status IN ('pending', 'processing', 'retry_wait')) x
     WHERE c.status = 'sent' AND x.n > 0 ORDER BY x.last NULLS FIRST, c.id
  LOOP
    v_end := GREATEST(p.last, v_now) + interval '1 minute';
    v_pushes := v_pushes || jsonb_build_array(private.push_row_v1(p.row) || jsonb_build_object('starts_at', (p.row).fired_at, 'ends_at', v_end,
      'people', (p.row).audience_count, 'waits_for', NULL, 'late', false));
    v_free := GREATEST(v_free, v_end); v_before := jsonb_build_object('id', p.id, 'title', p.title);
  END LOOP;
  FOR p IN SELECT c AS row, c.id, c.title, c.audience, c.scheduled_for FROM public.admin_push_campaigns c
            WHERE c.status = 'scheduled' AND c.scheduled_for < v_to ORDER BY c.scheduled_for, c.id
  LOOP
    v_people := CASE WHEN p.audience <> 'explorers' THEN (v_size->>'hosts')::integer ELSE 0 END + CASE WHEN p.audience <> 'hosts' THEN (v_size->>'explorers')::integer ELSE 0 END;
    v_late := COALESCE(v_free > p.scheduled_for, false);
    v_start := CASE WHEN v_late THEN v_free ELSE p.scheduled_for END;
    v_end := v_start + make_interval(mins => GREATEST(1, ceil(v_people::numeric / v_pace)::integer));
    v_pushes := v_pushes || jsonb_build_array(private.push_row_v1(p.row) || jsonb_build_object('starts_at', v_start, 'ends_at', v_end, 'people', v_people,
      'waits_for', CASE WHEN v_late THEN v_before END, 'late', v_late));
    v_free := v_end; v_before := jsonb_build_object('id', p.id, 'title', p.title);
  END LOOP;

  SELECT COALESCE(jsonb_agg(x.item ORDER BY x.at, x.sort), '[]') INTO v_alerts FROM (
    SELECT min(e.at) AS at, a.sort, jsonb_build_object('alert_id', a.id, 'name', a.name, 'audience', a.audience, 'at', min(e.at), 'zone', NULL,
        'time', private.push_time_label_v1(a.send_time), 'people', COALESCE(sum(e.people) FILTER (WHERE NOT e.skipped), 0),
        'events', jsonb_agg(to_jsonb(e) ORDER BY e.at, e.title)) AS item
      FROM public.push_alerts a CROSS JOIN LATERAL private.push_alert_events_v1(a.id, v_now, v_to) e
     WHERE a.time_zone = 'event' AND a.is_on AND private.push_alert_released_v1(a.moment)
     GROUP BY a.id, (e.at AT TIME ZONE p_zone)::date
    UNION ALL
    SELECT t.at, a.sort, jsonb_build_object('alert_id', a.id, 'name', a.name, 'audience', a.audience, 'at', t.at, 'zone', a.time_zone,
        'time', private.push_time_label_v1(a.send_time), 'people', NULL, 'events', NULL)
      FROM public.push_alerts a
      CROSS JOIN LATERAL generate_series((v_now AT TIME ZONE a.time_zone)::date, (v_to AT TIME ZONE a.time_zone)::date, interval '1 day') d(day)
      CROSS JOIN LATERAL (SELECT (d.day + a.send_time::interval) AT TIME ZONE a.time_zone AS at) t
     WHERE a.time_zone <> 'event' AND a.is_on AND private.push_alert_released_v1(a.moment) AND t.at < v_to
       AND NOT EXISTS (SELECT 1 FROM public.push_alert_runs r WHERE r.alert_id = a.id AND r.day = d.day::date)
       AND t.at > v_now - interval '2 minutes') x;

  RETURN jsonb_build_object('now', v_now, 'zone', p_zone, 'pace_per_minute', v_pace, 'pushes', v_pushes,
    'drafts', (SELECT COALESCE(jsonb_agg(public.issue_4383_push_row(d) ORDER BY d.updated_at DESC, d.id), '[]') FROM public.admin_push_campaigns d WHERE d.status = 'draft'),
    'alerts', v_alerts);
END $$;

-- 50 at a time, newest first. A sent push stays on its place in the list while it is still going.
CREATE FUNCTION public.admin_push_sent_v1(p_before timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL, p_audience text DEFAULT NULL, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_items jsonb; v_next jsonb;
BEGIN
  PERFORM private.admin_push_only_v1();
  IF p_audience IS NOT NULL AND p_audience NOT IN ('hosts', 'explorers') THEN RAISE EXCEPTION 'invalid_audience' USING ERRCODE = '22023'; END IF;
  WITH found AS (
    SELECT p AS row, p.id, p.fired_at, row_number() OVER (ORDER BY p.fired_at DESC, p.id DESC) AS n FROM public.admin_push_campaigns p
     WHERE p.fired_at IS NOT NULL AND (p_before IS NULL OR (p.fired_at, p.id) < (p_before, COALESCE(p_before_id, '00000000-0000-0000-0000-000000000000')))
       AND (p_audience IS NULL OR p.audience IN (p_audience, 'both'))
       AND (NULLIF(btrim(p_search), '') IS NULL OR strpos(lower(p.title || ' ' || p.body), lower(btrim(p_search))) > 0)
     ORDER BY p.fired_at DESC, p.id DESC LIMIT 51)
  SELECT COALESCE(jsonb_agg(private.push_row_v1(f.row) || private.push_numbers_v1((f.row).campaign_id)
           || jsonb_build_object('sent_at', f.fired_at, 'was_announcement', (f.row).announcement_id IS NOT NULL) ORDER BY f.n) FILTER (WHERE f.n <= 50), '[]'),
         CASE WHEN count(*) > 50 THEN (SELECT jsonb_build_object('before', l.fired_at, 'before_id', l.id) FROM found l WHERE l.n = 50) END
    INTO v_items, v_next FROM found f;
  RETURN jsonb_build_object('items', v_items, 'next', v_next);
END $$;

CREATE FUNCTION public.admin_push_home_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.admin_push_only_v1();
  RETURN jsonb_build_object(
    'next_push', (SELECT jsonb_build_object('id', p.id, 'title', p.title, 'scheduled_for', p.scheduled_for, 'timezone', p.timezone, 'audience', p.audience)
      FROM public.admin_push_campaigns p WHERE p.status = 'scheduled' ORDER BY p.scheduled_for, p.id LIMIT 1),
    'pushes_7d', (SELECT count(*) FROM public.admin_push_campaigns p WHERE p.status = 'scheduled' AND p.scheduled_for < now() + interval '7 days'),
    'last_push', (SELECT jsonb_build_object('id', p.id, 'title', p.title, 'sent_at', p.fired_at, 'audience', p.audience, 'people', p.audience_count,
        'reached', private.push_numbers_v1(p.campaign_id)->'on_phone')
      FROM public.admin_push_campaigns p WHERE p.fired_at IS NOT NULL ORDER BY p.fired_at DESC, p.id DESC LIMIT 1),
    'attention', (SELECT COALESCE(jsonb_agg(f - 'href' - 'timezone' ORDER BY f->>'at' DESC), '[]') FROM jsonb_array_elements(public.issue_4383_communications_failures()) f WHERE f->>'kind' = 'push'));
END $$;

DO $access$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname IN ('admin_push_alerts_v1', 'admin_push_alert_save_v1',
      'admin_push_alert_skip_v1', 'admin_push_alert_test_v1', 'admin_push_schedule_v1', 'admin_push_sent_v1', 'admin_push_home_v1'))
    OR (p.pronamespace = 'private'::regnamespace AND p.proname IN ('admin_push_only_v1', 'push_time_label_v1', 'push_kind_counts_v1', 'push_alert_released_v1', 'push_alert_json_v1',
      'push_letters_apart_v1', 'push_words_checked_v1', 'push_alert_events_v1', 'push_numbers_v1', 'push_row_v1'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    IF f::text NOT LIKE 'private.%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f); END IF;
  END LOOP;
END $access$;

COMMIT;
