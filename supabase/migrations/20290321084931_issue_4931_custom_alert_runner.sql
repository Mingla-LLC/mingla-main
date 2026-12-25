-- #4931: the alerts the team builds, running.
--
--   Runner   private.custom_alerts_tick_v1, started by the job that sends scheduled pushes every minute.
--            It finds new starts, waits, checks again, holds everyone to one a day, sends through the outbox
--            and pauses an alert that fails three times in a row. With nothing on it is one cheap read.
--   Admin    admin_custom_alert_save_v1, _delete_v1, _count_v1, _test_v1; `custom` and `custom_ready` in
--            admin_push_alerts_v1; needs_fixing in admin_push_home_v1.
--   Tidy-up  Finished lines are cleared after 13 months, except those that remember "once per person, ever".
--
-- Stop them all at once:   UPDATE public.push_settings SET custom_alerts_on = false;
--   Everyone in the wait and everyone queued is left out. Setting it back to true starts from that moment.
--
-- Down path: set custom_alerts_on = false first. Then put back issue_4383_fire_due_communications without its
-- custom alerts block, push_sweep_v1 from 20290317104931, admin_push_alerts_v1, admin_push_home_v1 and
-- private.push_words_checked_v1 from 20290321044931 and private.push_settings_changed_v1 from 20290321054931;
-- drop the admin_custom_alert_* functions and the private functions made here, then the index
-- notifications_custom_alert_4931_idx. The columns can stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.push_settings ADD COLUMN custom_alerts_on boolean NOT NULL DEFAULT true;

-- When a person was first due. due_at moves when they already had an alert that day; three days are counted from here.
ALTER TABLE public.custom_alert_people ADD COLUMN wanted_at timestamptz NOT NULL;
CREATE INDEX custom_alert_people_done_4931_idx ON public.custom_alert_people (done_at) WHERE state <> 'waiting';

-- A deleted alert keeps its switch, so an undo gives back what was there. The runner skips it.
ALTER TABLE public.custom_alerts DROP CONSTRAINT custom_alerts_on,
  ADD CONSTRAINT custom_alerts_on CHECK (state <> 'on' OR switched_on_at IS NOT NULL);
DROP INDEX public.custom_alerts_on_idx;
CREATE INDEX custom_alerts_on_idx ON public.custom_alerts (looked_until) WHERE state = 'on' AND deleted_at IS NULL;
COMMENT ON TABLE public.custom_alerts IS '#4931: alerts the team builds. private.custom_alerts_tick_v1 sends them.';

CREATE INDEX notifications_custom_alert_4931_idx ON public.notifications ((data->>'alert_id'), created_at)
  WHERE type IN ('custom_alert', 'business.custom_alert');

-- From a start to a message --------------------------------------------------------------------------

-- The rows a start function gives. A name without its function has moved, and says so.
CREATE FUNCTION private.custom_alert_starts_v1(a public.custom_alerts, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (user_id uuid, start_key text, brand_id uuid, event_id uuid, started_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := format('private.custom_start_%s_v1', a.starts);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.custom_alert_lists_v1() l WHERE l.starts = a.starts AND l.app = a.app)
     OR to_regprocedure(v_name || '(timestamptz,timestamptz,text)') IS NULL THEN
    RAISE EXCEPTION 'custom_start_missing:%', a.starts USING ERRCODE = 'CA001';
  END IF;
  -- Conditions about a saved event, or opening it, leave out saved places and ideas.
  RETURN QUERY EXECUTE format('SELECT s.user_id, s.start_key, s.brand_id, s.event_id, s.started_at FROM %s($1, $2, $3) s WHERE $4 OR s.event_id IS NOT NULL', v_name)
    USING p_from, p_to, a.wait, a.starts <> 'saved' OR (cardinality(a.conditions) = 0 AND a.opens <> 'event');
END $$;

-- When it should go. The next morning is 9:00 AM where the person is.
CREATE FUNCTION private.custom_alert_due_v1(p_wait text, p_started timestamptz, p_user uuid, p_brand uuid, p_event uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_wait
    WHEN '1h' THEN p_started + interval '1 hour'
    WHEN '2d' THEN p_started + interval '2 days'
    WHEN '3d' THEN p_started + interval '3 days'
    WHEN '7d' THEN p_started + interval '7 days'
    WHEN 'morning' THEN (SELECT (l.at::date + CASE WHEN l.at::time < time '09:00' THEN 0 ELSE 1 END + time '09:00') AT TIME ZONE z.zone
      FROM (SELECT public.host_moment_zone_v1((SELECT p.timezone FROM public.profiles p WHERE p.id = p_user),
              (SELECT b.default_timezone FROM public.brands b WHERE b.id = p_brand), (SELECT e.timezone FROM public.events e WHERE e.id = p_event)) AS zone) z
      CROSS JOIN LATERAL (SELECT p_started AT TIME ZONE z.zone AS at) l)
    -- now; and a wait before an event, whose start is already the moment it is due.
    ELSE p_started END
$$;

-- Why this person no longer fits, or null when they do. Checked again on live data at the moment of sending.
CREATE FUNCTION private.custom_alert_why_not_v1(a public.custom_alerts, p public.custom_alert_people, p_at timestamptz)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id text := split_part(p.start_key, ':', 2);
  v_there boolean;
  v_cond text;
  v_fits boolean;
BEGIN
  IF (CASE a.app WHEN 'host' THEN EXISTS (SELECT 1 FROM public.creator_accounts c WHERE c.id = p.user_id AND c.deleted_at IS NOT NULL)
       ELSE EXISTS (SELECT 1 FROM public.profiles x WHERE x.id = p.user_id AND x.explorer_deleted_at IS NOT NULL) END) THEN
    RETURN 'account_gone';
  END IF;
  IF p.brand_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p.brand_id AND b.deleted_at IS NULL) THEN RETURN 'gone'; END IF;
  IF p.event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p.event_id AND e.deleted_at IS NULL AND e.status NOT IN ('cancelled', 'draft')) THEN
    RETURN 'gone';
  END IF;
  -- What started it may have been taken back.
  v_there := CASE
    WHEN a.starts IN ('brand_followed', 'followed_host') THEN EXISTS (SELECT 1 FROM public.brand_follows f WHERE f.id::text = v_id)
    WHEN a.starts = 'saved' THEN EXISTS (SELECT 1 FROM public.saved_card s WHERE s.profile_id = p.user_id AND (s.id::text = v_id OR s.experience_id = v_id))
    WHEN a.starts = 'got_ticket' THEN EXISTS (SELECT 1 FROM public.orders o WHERE o.id::text = v_id AND o.payment_status IN ('paid', 'partial_refund') AND o.cancelled_at IS NULL)
    WHEN a.starts = 'no_new_event' THEN NOT EXISTS (SELECT 1 FROM public.events e JOIN public.events n ON n.brand_id = e.brand_id
      WHERE e.id::text = v_id AND n.deleted_at IS NULL AND (n.published_at, n.id) > (e.published_at, e.id) AND n.published_at <= p_at)
    WHEN a.starts = 'event_coming_up' THEN EXISTS (SELECT 1 FROM public.event_dates d JOIN public.events e ON e.id = d.event_id
      WHERE d.id::text = v_id AND d.status = 'active' AND (d.start_at AT TIME ZONE public.host_moment_zone_v1(d.timezone, e.timezone))::date::text = split_part(p.start_key, ':', 3))
    ELSE true END;
  IF NOT v_there THEN RETURN 'gone'; END IF;
  IF p.event_id IS NOT NULL AND a.starts <> 'checked_in' AND private.custom_event_begins_v1(p, p_at) IS NULL
     AND EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = p.event_id) THEN
    RETURN 'event_begun';
  END IF;

  FOREACH v_cond IN ARRAY a.conditions LOOP
    IF NOT EXISTS (SELECT 1 FROM private.custom_alert_lists_v1() l WHERE l.starts = a.starts AND v_cond = ANY (l.conditions))
       OR to_regprocedure(format('private.custom_cond_%s_%s_v1(public.custom_alert_people,timestamptz)', a.app, v_cond)) IS NULL THEN
      RAISE EXCEPTION 'custom_condition_missing:%', v_cond USING ERRCODE = 'CA002';
    END IF;
    EXECUTE format('SELECT private.custom_cond_%s_%s_v1($1, $2)', a.app, v_cond) INTO v_fits USING p, p_at;
    IF v_fits IS NOT TRUE THEN RETURN v_cond; END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- What the words are filled with. A name nobody gave is empty, and the space before it goes too.
CREATE FUNCTION private.custom_alert_details_v1(a public.custom_alerts, p public.custom_alert_people, p_at timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE a.app WHEN 'host' THEN jsonb_build_object('host', COALESCE(n.first, ''), 'brand', COALESCE(b.name, ''),
        'followers', (SELECT count(*)::text FROM public.brand_follows f WHERE f.brand_id = p.brand_id))
      ELSE jsonb_build_object('name', COALESCE(n.first, ''), 'host', COALESCE(b.name, ''), 'city', COALESCE(private.custom_person_city_v1(p.user_id), '')) END
    || jsonb_build_object('event', COALESCE(btrim(e.title), ''), 'date', COALESCE(to_char(private.custom_event_begins_v1(p, p_at) AT TIME ZONE
         public.host_moment_zone_v1((SELECT d.timezone FROM public.event_dates d WHERE d.event_id = p.event_id ORDER BY d.start_at LIMIT 1), e.timezone), 'Dy FMDD Mon'), ''))
    FROM (SELECT split_part(btrim(COALESCE(
            CASE WHEN a.app = 'host' THEN (SELECT NULLIF(btrim(c.display_name), '') FROM public.creator_accounts c WHERE c.id = p.user_id) END,
            (SELECT COALESCE(NULLIF(btrim(x.first_name), ''), NULLIF(btrim(x.display_name), '')) FROM public.profiles x WHERE x.id = p.user_id))), ' ', 1) AS first) n
    LEFT JOIN public.brands b ON b.id = p.brand_id LEFT JOIN public.events e ON e.id = p.event_id
$$;

-- Where a tap lands. A host's pages are those of the brand this is about.
CREATE FUNCTION private.custom_alert_link_v1(p_app text, p_opens text, p_brand uuid, p_event uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_app = 'host' AND p_opens = 'event' THEN (SELECT 'mingla-business://' || e.event_type || '/' || e.id FROM public.events e WHERE e.id = p_event)
    WHEN p_app = 'host' AND p_opens = 'brand' THEN 'mingla-business://brand/' || p_brand
    WHEN p_app = 'explorer' AND p_opens = 'event' THEN 'mingla://event/' || p_event
    WHEN p_app = 'explorer' AND p_opens = 'host' THEN (SELECT 'mingla://b/' || lower(b.slug) FROM public.brands b WHERE b.id = p_brand)
    WHEN l.link LIKE '%<brand>%' THEN replace(l.link, '<brand>', p_brand::text)
    ELSE l.link END
    FROM (SELECT public.issue_4383_push_deep_link(p_app, p_opens) AS link) l
$$;

-- The runner -----------------------------------------------------------------------------------------

-- Leave out everyone in the wait and everyone whose message has not gone yet, for one alert or for all.
-- One that has been tried once may already be in that person's list, so it counts as sent.
CREATE FUNCTION private.custom_alert_drop_v1(p_alert uuid, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_waiting integer; v_queued integer;
BEGIN
  UPDATE public.custom_alert_people SET state = 'dropped', reason = p_reason, done_at = clock_timestamp()
   WHERE state = 'waiting' AND (p_alert IS NULL OR alert_id = p_alert);
  GET DIAGNOSTICS v_waiting = ROW_COUNT;
  WITH back AS (
    UPDATE public.notification_outbox o SET status = 'done', processed_at = clock_timestamp(), next_attempt_at = NULL, last_error = 'custom_alert_' || p_reason
     WHERE o.category_key IN ('custom_alert', 'business.custom_alert') AND o.status IN ('pending', 'retry_wait') AND o.attempts = 0 AND NOT o.payload ? 'test'
       AND (p_alert IS NULL OR o.payload->>'alert_id' = p_alert::text)
    RETURNING (o.payload->>'person_id')::bigint AS id)
  UPDATE public.custom_alert_people p SET state = 'dropped', reason = p_reason FROM back WHERE p.id = back.id;
  GET DIAGNOSTICS v_queued = ROW_COUNT;
  RETURN v_waiting + v_queued;
END $$;

-- One person who is due: send, leave out, drop, or try again when their day is up.
CREATE FUNCTION private.custom_alert_person_v1(p_id bigint, p_now timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p public.custom_alert_people%ROWTYPE;
  a public.custom_alerts%ROWTYPE;
  v_user uuid;
  v_last timestamptz;
  v_state text;
  v_reason text;
  v_details jsonb;
  v_link text;
  v_title text;
  v_body text;
BEGIN
  SELECT x.user_id INTO v_user FROM public.custom_alert_people x WHERE x.id = p_id;
  -- One runner at a time per person. Whoever comes second reads what the first one did, a minute later.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('custom_alert:' || v_user, 4931)) THEN RETURN 'busy'; END IF;
  SELECT * INTO p FROM public.custom_alert_people x WHERE x.id = p_id AND x.state = 'waiting' AND x.due_at <= p_now FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'busy'; END IF;
  SELECT * INTO a FROM public.custom_alerts x WHERE x.id = p.alert_id AND x.state = 'on' AND x.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN 'busy'; END IF;

  IF p_now > p.wanted_at + interval '3 days' THEN
    v_state := 'dropped'; v_reason := 'waited_too_long';
  ELSIF a.how_often <> 'each' AND EXISTS (SELECT 1 FROM public.custom_alert_people x WHERE x.alert_id = a.id AND x.user_id = p.user_id AND x.state = 'sent'
          AND (a.how_often = 'once' OR x.done_at > p_now - interval '7 days')) THEN
    v_state := 'left_out'; v_reason := CASE a.how_often WHEN 'once' THEN 'already_sent' ELSE 'this_week' END;
  ELSE
    v_reason := private.custom_alert_why_not_v1(a, p, p_now);
    IF v_reason IS NOT NULL THEN
      v_state := CASE v_reason WHEN 'event_begun' THEN 'dropped' ELSE 'left_out' END;
    ELSE
      -- They had one in the last 24 hours: wait until it is a day old, then check everything again.
      SELECT max(x.done_at) INTO v_last FROM public.custom_alert_people x WHERE x.user_id = p.user_id AND x.state = 'sent' AND x.done_at > p_now - interval '24 hours';
      IF v_last IS NOT NULL THEN
        UPDATE public.custom_alert_people SET due_at = v_last + interval '24 hours' WHERE id = p.id;
        RETURN 'waiting';
      END IF;
    END IF;
  END IF;

  IF v_state IS NULL THEN
    IF a.opens = 'event' AND p.event_id IS NULL THEN
      -- The team changed where it opens while a saved place was waiting.
      v_state := 'left_out'; v_reason := 'no_event';
    ELSE
      v_details := private.custom_alert_details_v1(a, p, p_now);
      v_title := btrim(private.push_fill_v1(a.title, v_details)); v_body := btrim(private.push_fill_v1(a.body, v_details));
      IF v_title IS NULL OR v_body IS NULL THEN RAISE EXCEPTION 'custom_alert_missing_detail:%', a.id; END IF;
      IF v_title = '' OR v_body = '' THEN
        -- Only a name was asked for, and this person never gave one.
        v_state := 'left_out'; v_reason := 'no_words';
      END IF;
    END IF;
  END IF;

  IF v_state IS NULL THEN
    v_link := private.custom_alert_link_v1(a.app, a.opens, p.brand_id, p.event_id);
    IF v_link IS NULL THEN RAISE EXCEPTION 'custom_opens_missing:%', a.opens USING ERRCODE = 'CA003'; END IF;
    -- MINGLA-INVARIANT: I-4931-CUSTOM-SENT-ONCE | issue #4931 | One line in custom_alert_people makes at most one message: its id is the outbox key, and it leaves the wait in the same transaction.
    INSERT INTO public.notification_outbox (category_key, user_id, brand_id, payload, idempotency_key, status, next_attempt_at)
    VALUES (CASE a.app WHEN 'host' THEN 'business.custom_alert' ELSE 'custom_alert' END, p.user_id, CASE a.app WHEN 'host' THEN p.brand_id END,
      jsonb_strip_nulls(jsonb_build_object('alert_id', a.id, 'person_id', p.id, 'title', v_title, 'body', v_body, 'button', a.button, 'sound', a.sound,
        'deep_link', v_link, 'eventId', p.event_id, 'brandId', p.brand_id)),
      'custom_alert:' || p.id, 'retry_wait', p_now);
    v_state := 'sent'; v_reason := NULL;
  END IF;
  UPDATE public.custom_alert_people SET state = v_state, reason = v_reason, done_at = p_now WHERE id = p.id;
  RETURN v_state;
END $$;

-- MINGLA-INVARIANT: I-4931-CUSTOM-NEVER-THE-PAST | issue #4931 | Only what started after the alert was switched on counts, however far back the runner looks.
-- MINGLA-INVARIANT: I-4931-CUSTOM-ONE-FAILURE-STAYS-SMALL | issue #4931 | Each alert is found and each person is sent in a block of their own. An alert that fails three runs in a row pauses and says why; the rest carry on.
CREATE FUNCTION private.custom_alerts_tick_v1(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.custom_alerts%ROWTYPE;
  r record;
  v_on uuid[] := '{}';
  v_bad jsonb := '{}';
  v_stop timestamptz := clock_timestamp() + interval '10 seconds';
  v_room integer;
  v_found integer := 0;
  v_n integer;
  v_did text;
  v_count jsonb := '{"sent": 0, "left_out": 0, "dropped": 0, "waiting": 0, "busy": 0}';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.custom_alerts x WHERE x.state = 'on' AND x.deleted_at IS NULL)
     OR NOT (SELECT s.custom_alerts_on FROM public.push_settings s) THEN
    RETURN '{"idle": true}';
  END IF;

  -- Find. Ten minutes of overlap catches what was saved late; the unique key keeps it to one line.
  FOR a IN SELECT * FROM public.custom_alerts x WHERE x.state = 'on' AND x.deleted_at IS NULL
            ORDER BY x.looked_until NULLS FIRST, x.id LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    EXIT WHEN clock_timestamp() > v_stop;
    v_on := v_on || a.id;
    BEGIN
      INSERT INTO public.custom_alert_people (alert_id, user_id, start_key, brand_id, event_id, started_at, due_at, wanted_at)
      SELECT a.id, s.user_id, s.start_key, s.brand_id, s.event_id, s.started_at, d.due, d.due
        FROM private.custom_alert_starts_v1(a, GREATEST(a.switched_on_at, a.looked_until - interval '10 minutes'), p_now) s
        CROSS JOIN LATERAL (SELECT private.custom_alert_due_v1(a.wait, s.started_at, s.user_id, s.brand_id, s.event_id) AS due) d
      ON CONFLICT (alert_id, user_id, start_key) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_found := v_found + v_n;
      UPDATE public.custom_alerts SET looked_until = p_now WHERE id = a.id;
    EXCEPTION WHEN OTHERS THEN
      v_bad := v_bad || jsonb_build_object(a.id::text, jsonb_build_object('code', SQLSTATE, 'error', left(SQLERRM, 300)));
    END;
  END LOOP;

  -- Send. No more than the pace has room for, so nobody is checked long before their message goes.
  SELECT private.push_pace_v1() - count(*) INTO v_room FROM public.notification_outbox o
   WHERE o.category_key IN ('custom_alert', 'business.custom_alert') AND o.status IN ('pending', 'retry_wait');
  FOR r IN SELECT x.id, x.alert_id FROM public.custom_alert_people x WHERE x.state = 'waiting' AND x.due_at <= p_now AND x.alert_id = ANY (v_on)
            ORDER BY x.started_at, x.id LIMIT 500
  LOOP
    EXIT WHEN (v_count->>'sent')::integer >= v_room OR clock_timestamp() > v_stop;
    CONTINUE WHEN v_bad ? r.alert_id::text;
    BEGIN
      v_did := private.custom_alert_person_v1(r.id, p_now);
      v_count := v_count || jsonb_build_object(v_did, (v_count->>v_did)::integer + 1);
    EXCEPTION WHEN OTHERS THEN
      v_bad := v_bad || jsonb_build_object(r.alert_id::text, jsonb_build_object('code', SQLSTATE, 'error', left(SQLERRM, 300)));
    END;
  END LOOP;
  -- Custom alerts go before a push that is still going out.
  IF (v_count->>'sent')::integer > 0 THEN PERFORM private.push_news_respace_v1(); END IF;

  UPDATE public.custom_alerts SET failures = 0 WHERE id = ANY (v_on) AND failures > 0 AND NOT v_bad ? id::text;
  FOR r IN UPDATE public.custom_alerts x SET failures = x.failures + 1 FROM jsonb_each(v_bad) b WHERE x.id::text = b.key RETURNING x.id, x.failures, x.name, b.value AS why LOOP
    CONTINUE WHEN r.failures < 3;
    PERFORM private.custom_alert_drop_v1(r.id, 'needs_fixing');
    UPDATE public.custom_alerts SET state = 'needs_fixing', revision = revision + 1, updated_at = now(), updated_by = NULL,
           paused_reason = CASE r.why->>'code' WHEN 'CA001' THEN 'starts_moved' WHEN 'CA002' THEN 'condition_moved' WHEN 'CA003' THEN 'opens_moved' ELSE 'kept_failing' END
     WHERE id = r.id;
    INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (NULL, 'pause_custom_alert', 'custom_alert', r.id, jsonb_build_object('name', r.name) || r.why);
  END LOOP;
  RETURN v_count || jsonb_build_object('found', v_found, 'failed', (SELECT count(*) FROM jsonb_object_keys(v_bad)));
END $$;

-- What nobody needs any more.
CREATE FUNCTION private.custom_alerts_tidy_v1(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  -- MINGLA-INVARIANT: I-4931-CUSTOM-ONCE-EVER | issue #4931 | A line that remembers "once per person, ever" stays as long as its alert does.
  DELETE FROM public.custom_alert_people WHERE id IN (
    SELECT p.id FROM public.custom_alert_people p JOIN public.custom_alerts a ON a.id = p.alert_id
     WHERE p.state <> 'waiting' AND p.done_at < p_now - interval '13 months' AND NOT (p.state = 'sent' AND a.how_often = 'once' AND a.deleted_at IS NULL)
     LIMIT 5000);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Long past the undo: its wait is not needed.
  UPDATE public.custom_alert_people p SET state = 'dropped', reason = 'deleted', done_at = p_now
    FROM public.custom_alerts a WHERE a.id = p.alert_id AND a.deleted_at < p_now - interval '10 minutes' AND p.state = 'waiting';
  DELETE FROM public.admin_push_campaigns WHERE status = 'draft' AND deleted_at < p_now - interval '30 days';
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION private.push_settings_changed_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, metadata)
  VALUES (auth.uid(), 'change_push_settings', 'push_settings', jsonb_build_object(
    'before', to_jsonb(OLD) - 'id' - 'next_free_at' - 'updated_at', 'after', to_jsonb(NEW) - 'id' - 'next_free_at' - 'updated_at'));
  IF OLD.custom_alerts_on AND NOT NEW.custom_alerts_on THEN PERFORM private.custom_alert_drop_v1(NULL, 'stopped'); END IF;
  -- What happened while they were stopped is not announced afterwards.
  IF NEW.custom_alerts_on AND NOT OLD.custom_alerts_on THEN
    UPDATE public.custom_alerts SET switched_on_at = clock_timestamp(), looked_until = NULL, failures = 0 WHERE state = 'on';
  END IF;
  IF (NEW.lane_on, NEW.pace) IS DISTINCT FROM (OLD.lane_on, OLD.pace) THEN PERFORM private.push_news_respace_v1(); END IF;
  RETURN NULL;
END $$;

-- For Admin ------------------------------------------------------------------------------------------

-- Refuse a detail the words cannot use. The same check for a built-in alert and a custom one.
CREATE FUNCTION private.push_details_checked_v1(p_variant text, p_title text, p_body text, p_names text[])
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_bad record;
BEGIN
  -- A name it does not know, or a bracket on its own, which would show on someone's phone as typed.
  SELECT f.field, d.name INTO v_bad
    FROM (VALUES (1, 'title', p_title), (2, 'body', p_body)) f(n, field, words)
    CROSS JOIN LATERAL (
      SELECT x AS name FROM private.push_details_in_v1(f.words) x WHERE x <> ALL (p_names)
      UNION ALL SELECT '' WHERE regexp_replace(f.words, '\{[^{}]+\}', '', 'g') ~ '[{}]') d
   ORDER BY f.n, d.name LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  RAISE EXCEPTION 'unknown_detail' USING ERRCODE = '22023', DETAIL = jsonb_build_object('variant', p_variant, 'field', v_bad.field,
    'detail', v_bad.name, 'closest', (SELECT n FROM unnest(p_names) n
      WHERE private.push_letters_apart_v1(lower(v_bad.name), lower(n)) <= GREATEST(1, length(n) / 2)
      ORDER BY private.push_letters_apart_v1(lower(v_bad.name), lower(n)), n LIMIT 1))::text;
END $$;

-- Everything an alert must be, trimmed. Saving, counting and testing all ask this.
CREATE FUNCTION private.custom_alert_valid_v1(a public.custom_alerts)
RETURNS public.custom_alerts LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l record;
BEGIN
  a.name := btrim(COALESCE(a.name, ''), E' \t\r\n'); a.title := btrim(COALESCE(a.title, ''), E' \t\r\n'); a.body := btrim(COALESCE(a.body, ''), E' \t\r\n');
  a.button := NULLIF(btrim(a.button), '');
  a.conditions := ARRAY(SELECT DISTINCT c FROM unnest(a.conditions) c ORDER BY c);
  IF a.name = '' THEN RAISE EXCEPTION 'name_required' USING ERRCODE = '22023'; END IF;
  IF char_length(a.name) > 80 THEN RAISE EXCEPTION 'name_too_long' USING ERRCODE = '22023'; END IF;
  SELECT * INTO l FROM private.custom_alert_lists_v1() x WHERE x.starts = a.starts AND x.app = a.app;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_starts' USING ERRCODE = '22023'; END IF;
  IF a.wait IS NULL OR a.wait <> ALL (CASE a.starts WHEN 'event_coming_up' THEN ARRAY['before_1d', 'before_2d', 'before_3d', 'before_7d']
      ELSE ARRAY['now', '1h', 'morning', '2d', '3d', '7d'] END) THEN RAISE EXCEPTION 'invalid_wait' USING ERRCODE = '22023'; END IF;
  IF NOT a.conditions <@ l.conditions OR array_position(a.conditions, NULL) IS NOT NULL THEN RAISE EXCEPTION 'invalid_conditions' USING ERRCODE = '22023'; END IF;
  IF a.title = '' THEN RAISE EXCEPTION 'title_required' USING ERRCODE = '22023'; END IF;
  IF a.body = '' THEN RAISE EXCEPTION 'message_required' USING ERRCODE = '22023'; END IF;
  IF char_length(a.title) > 65 THEN RAISE EXCEPTION 'title_too_long' USING ERRCODE = '22023'; END IF;
  IF char_length(a.body) > 178 THEN RAISE EXCEPTION 'message_too_long' USING ERRCODE = '22023'; END IF;
  PERFORM private.push_details_checked_v1(NULL, a.title, a.body, ARRAY(SELECT jsonb_object_keys(l.details)));
  IF char_length(a.button) > 24 THEN RAISE EXCEPTION 'invalid_button' USING ERRCODE = '22023'; END IF;
  -- An event or a host can only open where the start has one.
  IF NOT COALESCE(CASE a.opens WHEN 'event' THEN l.has_event WHEN 'host' THEN l.has_host WHEN 'brand' THEN a.app = 'host'
      ELSE public.issue_4383_push_deep_link(a.app, a.opens) IS NOT NULL END, false) THEN RAISE EXCEPTION 'invalid_opens' USING ERRCODE = '22023'; END IF;
  IF a.sound IS NULL OR a.sound NOT IN ('sound', 'quiet', 'list') THEN RAISE EXCEPTION 'invalid_sound' USING ERRCODE = '22023'; END IF;
  IF a.how_often IS NULL OR a.how_often NOT IN ('once', 'each', 'weekly') OR a.state IS NULL THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;
  RETURN a;
END $$;

-- The keys Admin sends, over what was there.
CREATE FUNCTION private.custom_alert_read_v1(a public.custom_alerts, p_alert jsonb)
RETURNS public.custom_alerts LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF jsonb_typeof(p_alert) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_alert) k WHERE k NOT IN
      ('name', 'app', 'starts', 'wait', 'conditions', 'title', 'body', 'button', 'opens', 'how_often', 'sound', 'state')) THEN
    RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_populate_record(a, p_alert);
EXCEPTION WHEN data_exception THEN
  RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023';
END $$;

CREATE FUNCTION private.custom_alert_json_v1(a public.custom_alerts)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', a.id, 'name', a.name, 'app', a.app, 'starts', a.starts, 'wait', a.wait, 'conditions', to_jsonb(a.conditions),
    'title', a.title, 'body', a.body, 'button', a.button, 'opens', a.opens, 'how_often', a.how_often, 'sound', a.sound,
    'state', a.state, 'paused_reason', a.paused_reason,
    'waiting', (SELECT count(*) FROM public.custom_alert_people p WHERE p.alert_id = a.id AND p.state = 'waiting'),
    -- Never on: nothing could have been recorded.
    'sent_30d', CASE WHEN a.switched_on_at IS NOT NULL THEN n.saved END,
    'opened_30d', CASE WHEN a.switched_on_at IS NOT NULL THEN n.opened END,
    'phone', (SELECT CASE WHEN count(*) > 0 THEN jsonb_build_object('accepted', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.push_jobs j WHERE j.message_id = m.id AND j.state = 'accepted')), 'people', count(*)) END
      FROM public.push_messages m WHERE m.created_at > now() - interval '30 days' AND m.notification_id IN (SELECT x.id FROM public.notifications x
        WHERE x.type IN ('custom_alert', 'business.custom_alert') AND x.data->>'alert_id' = a.id::text AND x.created_at > now() - interval '31 days')),
    'revision', a.revision, 'updated_at', a.updated_at, 'updated_by_name', public.issue_4383_person_label(a.updated_by))
    FROM (SELECT count(*) AS saved, count(*) FILTER (WHERE x.is_read OR x.read_at IS NOT NULL OR x.push_clicked) AS opened FROM public.notifications x
           WHERE x.type IN ('custom_alert', 'business.custom_alert') AND x.data->>'alert_id' = a.id::text AND x.created_at > now() - interval '30 days') n
$$;

CREATE FUNCTION public.admin_custom_alert_save_v1(p_id uuid, p_revision integer, p_alert jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  w public.custom_alerts%ROWTYPE;  -- as it was
  a public.custom_alerts%ROWTYPE;
  v_fresh boolean;
  v_dropped integer := 0;
BEGIN
  PERFORM private.admin_push_only_v1();
  IF p_id IS NOT NULL THEN
    SELECT * INTO w FROM public.custom_alerts WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'alert_not_found' USING ERRCODE = 'P0002'; END IF;
    IF p_revision IS DISTINCT FROM w.revision THEN RAISE EXCEPTION 'stale_revision' USING ERRCODE = 'PT409'; END IF;
    a := w;
  ELSE
    a.conditions := '{}'; a.how_often := 'once'; a.sound := 'quiet'; a.state := 'draft';
  END IF;
  a := private.custom_alert_valid_v1(private.custom_alert_read_v1(a, p_alert));
  IF p_alert ? 'state' AND a.state NOT IN ('draft', 'on', 'paused') THEN RAISE EXCEPTION 'invalid_changes' USING ERRCODE = '22023'; END IF;

  -- Switched on, or about other people than before: it starts from now.
  v_fresh := a.state = 'on' AND (w.state IS DISTINCT FROM 'on' OR (a.app, a.starts, a.wait, a.conditions) IS DISTINCT FROM (w.app, w.starts, w.wait, w.conditions));
  IF a.state = 'on' AND w.state IS DISTINCT FROM 'on' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('custom_alerts_on', 4931));
    IF (SELECT count(*) FROM public.custom_alerts x WHERE x.state = 'on' AND x.deleted_at IS NULL) >= 50 THEN RAISE EXCEPTION 'too_many_on' USING ERRCODE = '22023'; END IF;
  END IF;
  IF w.state = 'on' AND (v_fresh OR a.state <> 'on') THEN v_dropped := private.custom_alert_drop_v1(w.id, CASE a.state WHEN 'on' THEN 'changed' ELSE 'paused' END); END IF;
  IF v_fresh THEN a.switched_on_at := clock_timestamp(); a.looked_until := NULL; END IF;
  IF a.state <> 'needs_fixing' THEN a.paused_reason := NULL; a.failures := 0; END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.custom_alerts (name, app, starts, wait, conditions, title, body, button, opens, how_often, sound, state, switched_on_at, created_by, updated_by)
    VALUES (a.name, a.app, a.starts, a.wait, a.conditions, a.title, a.body, a.button, a.opens, a.how_often, a.sound, a.state, a.switched_on_at, auth.uid(), auth.uid())
    RETURNING * INTO a;
  ELSE
    UPDATE public.custom_alerts x SET name = a.name, app = a.app, starts = a.starts, wait = a.wait, conditions = a.conditions, title = a.title, body = a.body,
           button = a.button, opens = a.opens, how_often = a.how_often, sound = a.sound, state = a.state, paused_reason = a.paused_reason, failures = a.failures,
           switched_on_at = a.switched_on_at, looked_until = a.looked_until, revision = x.revision + 1, updated_at = now(), updated_by = auth.uid()
     WHERE x.id = p_id RETURNING * INTO a;
  END IF;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
  SELECT auth.uid(), CASE WHEN p_id IS NULL THEN 'create_custom_alert' ELSE 'update_custom_alert' END, 'custom_alert', a.id,
    jsonb_build_object('name', a.name, 'state', a.state, 'dropped', v_dropped,
      -- Only what changed: {title: {before, after}}.
      'changed', COALESCE((SELECT jsonb_object_agg(n.key, jsonb_build_object('before', o.value, 'after', n.value))
        FROM jsonb_each(to_jsonb(a)) n JOIN jsonb_each(to_jsonb(w)) o USING (key)
       WHERE p_id IS NOT NULL AND n.value IS DISTINCT FROM o.value AND n.key NOT IN ('updated_at', 'updated_by', 'revision', 'looked_until', 'failures')), '{}'::jsonb));
  RETURN private.custom_alert_json_v1(a) || jsonb_build_object('dropped', v_dropped);
END $$;

CREATE FUNCTION public.admin_custom_alert_delete_v1(p_id uuid, p_deleted boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.custom_alerts%ROWTYPE;
BEGIN
  PERFORM private.admin_push_only_v1();
  SELECT * INTO a FROM public.custom_alerts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'alert_not_found' USING ERRCODE = 'P0002'; END IF;
  IF COALESCE(p_deleted, true) = (a.deleted_at IS NOT NULL) THEN RETURN private.custom_alert_json_v1(a); END IF;
  IF a.deleted_at IS NULL THEN
    a.deleted_at := clock_timestamp();
  ELSE
    -- Within ten minutes it comes back as it was, with its wait. Later its wait is gone, so it comes back paused.
    IF a.state = 'on' AND (a.deleted_at < clock_timestamp() - interval '10 minutes'
        OR (SELECT count(*) FROM public.custom_alerts x WHERE x.state = 'on' AND x.deleted_at IS NULL) >= 50) THEN
      PERFORM private.custom_alert_drop_v1(a.id, 'deleted');
      a.state := 'paused';
    END IF;
    a.deleted_at := NULL;
  END IF;
  UPDATE public.custom_alerts SET deleted_at = a.deleted_at, state = a.state WHERE id = p_id;
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (auth.uid(), CASE WHEN a.deleted_at IS NULL THEN 'restore_custom_alert' ELSE 'delete_custom_alert' END, 'custom_alert', p_id, jsonb_build_object('name', a.name, 'state', a.state));
  RETURN private.custom_alert_json_v1(a);
END $$;

-- The last 30 days, through the functions the runner uses.
CREATE FUNCTION public.admin_custom_alert_count_v1(p_alert jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.custom_alerts%ROWTYPE;
  p public.custom_alert_people%ROWTYPE;
  r record;
  v_now timestamptz := now();
  v_stop timestamptz := clock_timestamp() + interval '5 seconds';
  v_happened integer;
  v_reached integer := 0;
  v_fits integer := 0;
  v_last timestamptz;
  v_goes timestamptz;
BEGIN
  PERFORM private.admin_push_only_v1();
  -- The words do not matter here; Admin counts before they are written.
  a.name := 'x'; a.sound := 'quiet'; a.state := 'draft'; a.how_often := 'once'; a.conditions := '{}';
  a := private.custom_alert_read_v1(a, p_alert - 'title' - 'body' - 'name');
  a.title := 'x'; a.body := 'x'; a.opens := COALESCE(a.opens, CASE a.app WHEN 'host' THEN 'home' ELSE 'explore' END);
  a := private.custom_alert_valid_v1(a);

  SELECT count(*) INTO v_happened FROM private.custom_alert_starts_v1(a, v_now - interval '30 days', v_now);
  FOR r IN SELECT s.*, d.due FROM private.custom_alert_starts_v1(a, v_now - interval '30 days', v_now) s
            CROSS JOIN LATERAL (SELECT private.custom_alert_due_v1(a.wait, s.started_at, s.user_id, s.brand_id, s.event_id) AS due) d
           WHERE d.due <= v_now ORDER BY s.user_id, d.due, s.start_key
  LOOP
    IF clock_timestamp() > v_stop THEN RETURN jsonb_build_object('happened', v_happened, 'reached', NULL, 'fits', NULL, 'people_per_day', NULL); END IF;
    v_reached := v_reached + 1;
    IF p.user_id IS DISTINCT FROM r.user_id THEN v_last := NULL; END IF;
    p.user_id := r.user_id; p.start_key := r.start_key; p.brand_id := r.brand_id; p.event_id := r.event_id; p.started_at := r.started_at; p.due_at := r.due;
    v_goes := GREATEST(r.due, v_last + interval '24 hours');
    CONTINUE WHEN v_last IS NOT NULL AND (a.how_often = 'once' OR (a.how_often = 'weekly' AND r.due < v_last + interval '7 days') OR v_goes > r.due + interval '3 days');
    IF private.custom_alert_why_not_v1(a, p, r.due) IS NULL THEN v_fits := v_fits + 1; v_last := v_goes; END IF;
  END LOOP;
  -- A start from the last few days is still waiting, so those days do not count.
  RETURN jsonb_build_object('happened', v_happened, 'reached', v_reached, 'fits', v_fits,
    'people_per_day', round(v_fits::numeric / (30 - CASE WHEN a.wait ~ '^[237]d$' THEN left(a.wait, 1)::integer WHEN a.wait = 'morning' THEN 1 ELSE 0 END), 1));
END $$;

CREATE FUNCTION public.admin_custom_alert_test_v1(p_alert jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.custom_alerts%ROWTYPE;
  v_me uuid := auth.uid();
  v_kind text;
  v_sample jsonb;
  v_brand uuid;
  v_event uuid;
  v_link text;
  v_n integer;
BEGIN
  PERFORM private.admin_push_only_v1();
  a.state := 'draft'; a.how_often := 'once';
  a := private.custom_alert_read_v1(a, p_alert);
  a.name := 'x'; a.conditions := '{}'; a.wait := CASE a.starts WHEN 'event_coming_up' THEN 'before_1d' ELSE 'now' END;
  a := private.custom_alert_valid_v1(a);
  SELECT l.details INTO v_sample FROM private.custom_alert_lists_v1() l WHERE l.starts = a.starts;
  v_kind := CASE a.app WHEN 'host' THEN 'business.custom_alert' ELSE 'custom_alert' END;

  -- A real page to land on: the newest event of a brand they are on, or the next one anybody can go to.
  IF a.app = 'host' THEN
    v_brand := NULLIF(public.push_host_link_v1('<brand>', v_me), '')::uuid;
    SELECT e.id INTO v_event FROM public.events e WHERE e.brand_id = v_brand AND e.deleted_at IS NULL ORDER BY e.created_at DESC, e.id LIMIT 1;
    v_link := private.custom_alert_link_v1(a.app, CASE WHEN a.opens = 'event' AND v_event IS NULL THEN 'brand' ELSE a.opens END, v_brand, v_event);
    IF v_link IS NULL OR (v_brand IS NULL AND a.opens = 'brand') THEN RAISE EXCEPTION 'test_needs_a_brand' USING ERRCODE = '22023'; END IF;
  ELSE
    SELECT e.id, e.brand_id INTO v_event, v_brand FROM public.events e JOIN public.event_dates d ON d.event_id = e.id AND d.status = 'active' AND d.start_at > now()
     WHERE e.deleted_at IS NULL AND e.visibility = 'public' AND e.status IN ('scheduled', 'live') ORDER BY d.start_at, e.id LIMIT 1;
    v_link := COALESCE(private.custom_alert_link_v1(a.app, a.opens, v_brand, v_event), public.issue_4383_push_deep_link('explorer', 'explore'));
  END IF;
  INSERT INTO public.notification_outbox (category_key, user_id, brand_id, payload, idempotency_key, status)
  VALUES (v_kind, v_me, CASE a.app WHEN 'host' THEN v_brand END, jsonb_strip_nulls(jsonb_build_object('test', true, 'title', 'Test: ' || private.push_fill_v1(a.title, v_sample),
      'body', private.push_fill_v1(a.body, v_sample), 'button', a.button, 'sound', a.sound, 'deep_link', v_link)),
    'test:custom_alert:' || v_me || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MI'), 'pending')
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'test_rate_limited' USING ERRCODE = 'P0001'; END IF;
  RETURN jsonb_build_object('queued', v_n);
END $$;

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.issue_4383_fire_due_communications()',
$was$  -- The news lane, when it is on (#4931).
$was$,
$new$  -- The alerts the team builds (#4931).
  BEGIN
    PERFORM private.custom_alerts_tick_v1(now());
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'custom alerts failed (%): %', SQLSTATE, left(SQLERRM, 200);
  END;

  -- The news lane, when it is on (#4931).
$new$),
    (2, 'public.push_sweep_v1()',
$was$BEGIN
  -- Nothing on our sender and nothing queued: one cheap read and out.
$was$,
$new$BEGIN
  -- Old custom alert lines and deleted drafts, every ten minutes. Their own block: this never holds a push back.
  IF extract(minute FROM now())::integer % 10 = 0 THEN
    BEGIN
      PERFORM private.custom_alerts_tidy_v1();
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'custom alerts tidy-up failed (%): %', SQLSTATE, left(SQLERRM, 200);
    END;
  END IF;
  -- Nothing on our sender and nothing queued: one cheap read and out.
$new$),
    (3, 'public.admin_push_alerts_v1()',
$was$    'custom', '[]'::jsonb);$was$,
$new$    'custom_ready', true,
    'custom', (SELECT COALESCE(jsonb_agg(private.custom_alert_json_v1(c) ORDER BY c.created_at DESC, c.id), '[]') FROM public.custom_alerts c WHERE c.deleted_at IS NULL));$new$),
    (4, 'public.admin_push_home_v1()',
$was$    'attention', (SELECT COALESCE(jsonb_agg(f - 'href' - 'timezone' ORDER BY f->>'at' DESC), '[]') FROM jsonb_array_elements(public.issue_4383_communications_failures()) f WHERE f->>'kind' = 'push'));$was$,
$new$    'attention', (SELECT COALESCE(jsonb_agg(x.f ORDER BY (x.f->>'at')::timestamptz DESC), '[]') FROM (
      SELECT f - 'href' - 'timezone' AS f FROM jsonb_array_elements(public.issue_4383_communications_failures()) f WHERE f->>'kind' = 'push'
      UNION ALL SELECT jsonb_build_object('kind', 'custom_alert', 'id', c.id, 'title', c.name, 'problem', 'needs_fixing', 'detail', c.paused_reason,
          'at', c.updated_at, 'campaign_id', NULL)
        FROM public.custom_alerts c WHERE c.state = 'needs_fixing' AND c.deleted_at IS NULL) x));$new$),
    (5, 'private.push_words_checked_v1(public.push_alerts,text,text,text)',
$was$  -- A name it does not know, or a bracket on its own, which would show on someone's phone as typed.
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
$was$,
$new$  PERFORM private.push_details_checked_v1(p_variant, v_title, v_body, ARRAY(SELECT d->>'name' FROM jsonb_array_elements(v_word->'details') d));
$new$),
    (6, 'private.push_words_checked_v1(public.push_alerts,text,text,text)',
$was$  v_bad record;
$was$, $new$$new$)
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#4931: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    v_def := replace(v_def, e.was, e.new);
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE v_def;
      v_def := NULL;
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_4931_edit();

DO $access$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'admin\_custom\_alert\_%')
    OR (p.pronamespace = 'private'::regnamespace AND (p.proname LIKE 'custom\_%' OR p.proname IN ('push_details_checked_v1', 'push_settings_changed_v1')))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    IF f::text NOT LIKE 'private.%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f); END IF;
  END LOOP;
END $access$;

COMMIT;
