-- #4931: news gets its own lane, so a big push never stands in front of an order or a payout.
--
--   1. push_settings holds one line: is the lane on, and how many people a minute. It ships OFF.
--   2. While it is off, claim_notification_outbox hands out everything, exactly as before.
--      While it is on, that function leaves news and custom alerts alone and claim_notification_news_v1
--      hands them out: ten at a time, at the pace in the table, to notify-outbox-drain's news mode.
--      Which function may take a row is read in the same statement that takes it, and a row is taken by
--      changing its status under a row lock. So switching over halfway through a send neither sends twice
--      nor leaves anyone out.
--   3. The job that starts scheduled pushes every minute also starts the news lane. No new timer.
--   4. Two kinds for custom alerts. Their push follows the person's Mingla updates switch.
--
-- Turn on:   UPDATE public.push_settings SET lane_on = true;
-- Step up:   UPDATE public.push_settings SET pace = 50;    then 150
-- Undo:      UPDATE public.push_settings SET lane_on = false;   (the old path takes over, at 12 a minute)
-- Each change is written to community_audit_log, and what is still waiting is spread out again.
--
-- Down path: set lane_on = false first. Then drop trigger push_settings_changed, functions
-- claim_notification_news_v1, private.push_news_kick_v1, private.push_news_respace_v1,
-- private.push_settings_changed_v1; put back private.push_pace_v1 (SELECT 12),
-- claim_notification_outbox from 20270812003384 without its first condition and claimed_at, can_send and
-- issue_3720_notification_denial_reason without private.push_switch_kind_v1 and private.push_master_off_v1, and
-- issue_4383_fire_due_communications without its last block. The table, the column and the kinds can stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Their own section, so the apps' settings do not list a second switch beside Mingla updates.
INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode, active) VALUES
  ('custom_alert', 'Custom alerts', true, 'normal', ARRAY['inapp', 'push'], 'reach_once', true),
  ('business.custom_alert', 'Custom alerts', true, 'normal', ARRAY['inapp', 'push'], 'reach_once', true);

CREATE TABLE public.push_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  lane_on boolean NOT NULL DEFAULT false,
  pace integer NOT NULL DEFAULT 12 CHECK (pace BETWEEN 1 AND 150),
  -- The pace is kept here: nobody is handed out before this moment.
  next_free_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.push_settings DEFAULT VALUES;
ALTER TABLE public.push_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_settings FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.push_settings IS '#4931: one line. Whether news has its own lane, and its pace.';

-- When the news lane took a row, so that one whose server died can be taken again.
ALTER TABLE public.notification_outbox ADD COLUMN claimed_at timestamptz;

-- The kinds the news lane carries.
CREATE FUNCTION private.push_news_kinds_v1()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert']
$$;
CREATE INDEX notification_outbox_news_4931_idx ON public.notification_outbox ((COALESCE(next_attempt_at, created_at)))
  WHERE category_key IN ('mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert')
    AND status IN ('pending', 'retry_wait', 'processing');

-- The old path is held to 12 a minute, whatever the number says.
CREATE OR REPLACE FUNCTION private.push_pace_v1()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN s.lane_on THEN s.pace ELSE 12 END FROM public.push_settings s
$$;

-- Whose switch a kind follows. A person who turned Mingla updates off gets a custom alert in their list only.
CREATE FUNCTION private.push_switch_kind_v1(p_kind text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_kind WHEN 'custom_alert' THEN 'mingla_updates' WHEN 'business.custom_alert' THEN 'business.mingla_update' ELSE p_kind END
$$;

-- MINGLA-INVARIANT: I-4931-MASTER-SWITCH | issue #4931 | With Explorer's main push switch off, news and custom alerts are saved in the person's list and never pushed. The Host app has no main switch, only one for each kind.
CREATE FUNCTION private.push_master_off_v1(p_user uuid, p_kind text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_kind IN ('mingla_updates', 'custom_alert')
     AND EXISTS (SELECT 1 FROM public.notification_preferences n WHERE n.user_id = p_user AND n.push_enabled IS FALSE)
$$;

-- MINGLA-INVARIANT: I-4931-NEWS-LANE-HANDOVER | issue #4931 | Exactly one path may take a news row at any moment, read in the statement that takes it, so switching the lane on or off halfway sends nobody two and misses nobody.
-- MINGLA-INVARIANT: I-4931-NEWS-PACE | issue #4931 | The news lane never hands out more people a minute than push_settings.pace, however many servers ask.
CREATE FUNCTION public.claim_notification_news_v1(p_limit integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.push_settings%ROWTYPE;
  v_now timestamptz;
  v_rows jsonb;
  v_n integer;
  v_next timestamptz;
BEGIN
  -- One caller at a time. The lane and the pace are read under this lock.
  SELECT * INTO s FROM public.push_settings FOR UPDATE;
  v_now := clock_timestamp();
  IF NOT s.lane_on THEN RETURN jsonb_build_object('on', false, 'rows', '[]'::jsonb, 'next_in_ms', NULL); END IF;
  IF s.next_free_at > v_now THEN
    RETURN jsonb_build_object('on', true, 'rows', '[]'::jsonb, 'next_in_ms', ceil(extract(epoch FROM s.next_free_at - v_now) * 1000)::integer);
  END IF;

  WITH picked AS (
    SELECT o.id FROM public.notification_outbox o
     WHERE o.category_key IN ('mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert')
       AND ((o.status IN ('pending', 'retry_wait') AND COALESCE(o.next_attempt_at, o.created_at) <= v_now)
         -- Its server died. Sending is keyed, so a second try cannot reach a person twice.
         OR (o.status = 'processing' AND o.claimed_at < v_now - interval '10 minutes'))
     ORDER BY (o.payload ? 'test') DESC, COALESCE(o.next_attempt_at, o.created_at), o.created_at, o.id
     LIMIT GREATEST(LEAST(p_limit, 10), 0) FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE public.notification_outbox o SET status = 'processing', claimed_at = v_now FROM picked WHERE o.id = picked.id RETURNING o.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'), count(*) INTO v_rows, v_n FROM taken t;

  v_next := v_now + make_interval(secs => v_n * 60.0 / s.pace);
  IF v_n > 0 THEN UPDATE public.push_settings SET next_free_at = v_next; END IF;
  SELECT GREATEST(v_next, min(COALESCE(o.next_attempt_at, o.created_at))) INTO v_next FROM public.notification_outbox o
   WHERE o.category_key IN ('mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert') AND o.status IN ('pending', 'retry_wait')
  HAVING count(*) > 0;
  RETURN jsonb_build_object('on', true, 'rows', v_rows,
    'next_in_ms', CASE WHEN v_next < v_now + interval '1 hour' THEN GREATEST(0, ceil(extract(epoch FROM v_next - v_now) * 1000))::integer END);
END $$;

-- Spread out what has not been tried yet at the pace of the moment: custom alerts first, then pushes in
-- their order. The end time on the schedule is read from these times.
CREATE FUNCTION private.push_news_respace_v1()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  -- The same lock as a push that is just going out.
  PERFORM pg_advisory_xact_lock(hashtextextended('issue_4383_push_pacing', 4383));
  UPDATE public.notification_outbox o SET status = 'retry_wait', next_attempt_at = now() + (x.n / private.push_pace_v1()) * interval '1 minute'
    FROM (SELECT q.id, row_number() OVER (ORDER BY (q.category_key LIKE '%custom_alert') DESC, COALESCE(q.next_attempt_at, q.created_at), q.created_at, q.id) - 1 AS n
            FROM public.notification_outbox q
           WHERE q.category_key IN ('mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert')
             AND q.status IN ('pending', 'retry_wait') AND q.attempts = 0 AND NOT q.payload ? 'test') x
   WHERE o.id = x.id AND o.status IN ('pending', 'retry_wait') AND o.attempts = 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE FUNCTION private.push_settings_changed_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.community_audit_log (actor_user_id, action, entity_type, metadata)
  VALUES (auth.uid(), 'change_push_settings', 'push_settings', jsonb_build_object(
    'before', to_jsonb(OLD) - 'id' - 'next_free_at' - 'updated_at', 'after', to_jsonb(NEW) - 'id' - 'next_free_at' - 'updated_at'));
  IF (NEW.lane_on, NEW.pace) IS DISTINCT FROM (OLD.lane_on, OLD.pace) THEN PERFORM private.push_news_respace_v1(); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER push_settings_changed AFTER UPDATE ON public.push_settings FOR EACH ROW
  WHEN ((to_jsonb(OLD) - 'next_free_at' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'next_free_at' - 'updated_at'))
  EXECUTE FUNCTION private.push_settings_changed_v1();

-- Start the news lane when it is on and someone is due in the next minute.
CREATE FUNCTION private.push_news_kick_v1()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_url text; v_key text;
BEGIN
  IF NOT (SELECT s.lane_on FROM public.push_settings s) OR NOT EXISTS (SELECT 1 FROM public.notification_outbox o
      WHERE o.category_key IN ('mingla_updates', 'business.mingla_update', 'custom_alert', 'business.custom_alert')
        AND ((o.status IN ('pending', 'retry_wait') AND COALESCE(o.next_attempt_at, o.created_at) <= now() + interval '1 minute')
          OR (o.status = 'processing' AND o.claimed_at < now() - interval '10 minutes'))) THEN
    RETURN false;
  END IF;
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
  IF v_url IS NULL OR v_key IS NULL THEN
    RAISE WARNING 'push: Vault supabase_url or service_role_key is missing, the news lane was not started';
    RETURN false;
  END IF;
  PERFORM net.http_post(url := v_url || '/functions/v1/notify-outbox-drain', body := '{"mode": "news"}'::jsonb,
    headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := 60000);
  RETURN true;
END $$;

CREATE FUNCTION pg_temp.issue_4931_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'public.claim_notification_outbox(integer)',
$was$      WHERE c.category_key NOT LIKE 'source_refund_%'
$was$,
$new$      WHERE c.category_key NOT LIKE 'source_refund_%'
        -- #4931: news and custom alerts have their own lane once it is on.
        AND (c.category_key <> ALL (private.push_news_kinds_v1()) OR NOT (SELECT s.lane_on FROM public.push_settings s))
$new$),
    -- The time the news lane once took it says nothing about this try.
    (1.5, 'public.claim_notification_outbox(integer)',
$was$     SET status = 'processing'
$was$,
$new$     SET status = 'processing', claimed_at = NULL
$new$),
    (2, 'public.can_send(uuid,text,text,text)',
$was$    SELECT enabled INTO v_pref_enabled
    FROM public.notification_channel_prefs
    WHERE user_id = p_user_id
      AND category_key = p_category_key
      AND channel = p_channel;$was$,
$new$    -- #4931: a custom alert's push also follows the Mingla updates switch. Its row is always saved.
    SELECT bool_and(enabled) INTO v_pref_enabled
    FROM public.notification_channel_prefs
    WHERE user_id = p_user_id
      AND category_key IN (p_category_key, CASE WHEN p_channel = 'push' THEN private.push_switch_kind_v1(p_category_key) END)
      AND channel = p_channel;
    IF p_channel = 'push' AND private.push_master_off_v1(p_user_id, p_category_key) THEN RETURN false; END IF;$new$),
    (3, 'public.issue_3720_notification_denial_reason(uuid,text,text,text)',
$was$    'mingla_updates',
$was$,
$new$    'mingla_updates',
    'custom_alert',
    'business.custom_alert',
$new$),
    (4, 'public.issue_3720_notification_denial_reason(uuid,text,text,text)',
$was$      AND pref.category_key = p_category_key
$was$,
$new$      AND pref.category_key IN (p_category_key, CASE WHEN p_channel = 'push' THEN private.push_switch_kind_v1(p_category_key) END)
$new$),
    (4.5, 'public.issue_3720_notification_denial_reason(uuid,text,text,text)',
$was$  IF p_channel IN ('email', 'sms') THEN
    SELECT suppression.reason$was$,
$new$  IF p_channel = 'push' AND private.push_master_off_v1(p_user_id, p_category_key) THEN
    RETURN 'preference_off';
  END IF;

  IF p_channel IN ('email', 'sms') THEN
    SELECT suppression.reason$new$),
    (5, 'public.issue_4383_fire_due_communications()',
$was$  RETURN jsonb_build_object(
    'pushes_sent', v_push_sent,$was$,
$new$  -- The news lane, when it is on (#4931).
  BEGIN
    PERFORM private.push_news_kick_v1();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'news lane not started (%): %', SQLSTATE, left(SQLERRM, 200);
  END;

  RETURN jsonb_build_object(
    'pushes_sent', v_push_sent,$new$)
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

REVOKE ALL ON FUNCTION public.claim_notification_news_v1(integer), private.push_news_kinds_v1(), private.push_pace_v1(), private.push_switch_kind_v1(text),
  private.push_master_off_v1(uuid, text),
  private.push_news_respace_v1(), private.push_settings_changed_v1(), private.push_news_kick_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_notification_news_v1(integer) TO service_role;

COMMIT;
