-- Issue #4847 M10 (P2): alerts, the Next up and History read models, saved
-- views, upload tokens, and the outreach runner's steps (b) to (d)
-- (Spec 4/8 M10, Spec 5/8 E10; S2, S8.19, S8.22, S15.1, S18.8, S22.3 to S22.5,
-- S28.3 to S28.5, S33.7, S37.8, S38.8; Q9, Q21, Q22; Seth's approved call 3).
--
--   1. crm_alerts: one Next up item on a card (a_lead, park_return,
--      answer_stale, follow_up, grade, task, missed_wa_call), raised once per
--      dedupe key, cleared by the act that answers it. RLS on, service_role only.
--   2. New A leads (S22.3, S22.4, SC-26). When a card's grade becomes A within
--      2 hours of it arriving in that pipeline and no call outcome is logged:
--      an a_lead alert with a call-by time of arrival + 15 minutes in the
--      card's city working hours (09:00 to 19:00, Monday to Friday; out of
--      hours, the next working morning). Told at once by Host app push and
--      email through the existing team path (team_mentions + notification_outbox:
--      admin.team_mention email, business.team_mention push held 22:00 to 07:00
--      by the drain): the main owner; with no owner the lead rotation picks
--      someone on shift and they become the owner; with nobody available the
--      card stays Up for grabs and everyone on the country's list is told
--      (every list when the card has no city). A call outcome clears it.
--   3. Clearing: a call outcome clears a_lead; an outbound touch or a call
--      clears park_return and follow_up; a grade clears grade; a re-asked
--      answer clears its answer_stale; a new park clears park_return; Lost or
--      Stopped clears everything open on that pipeline.
--   4. Closes the P0/P1 [TRANSITIONAL] follow-ups: crm_4847_park_returns adds a
--      park_return item instead of writing next_action/due_on (M3 exit), and
--      forms_session_make_card adds a follow_up item instead (M11 exit; its
--      finish clears the item). crm_icp_retire with move_to puts each moved,
--      now ungraded card in Next up under Grade (M1 exit, SC-10).
--   5. work_next_up(owner, scope): the sections in S2 order with the S15 and
--      S22 additions, each with a count, and the badge count (items due today
--      or overdue in the viewer's zone, capped at 99, S1.1).
--   6. crm_history(record, filter, pipeline, before, limit): one timeline over
--      crm_activity, admin_audit_log (with its reason; rows that only repeat an
--      activity row are left out), crm_email_log, form automation sends and
--      crm_alerts, 50 rows a page, each tagged Hosts, Creators or Both.
--      Calls (M7) and WhatsApp (M9) join it in P6 of #4847.
--   7. ops_saved_views (S18.8) with RPCs; crm_upload_tokens (Q7, read by E12 in P6).
--   8. outreach_runner_step(step): (b) unpark, (c) A-lead sweep, (d) stale
--      answers, each its own call (the outreach-runner edge function calls one
--      step per transaction). Ships OFF: ops_settings.outreach_runner.on = false
--      until Seth switches it on (Spec 5/8). The A-lead alert itself is raised
--      at once by the grade trigger and does not wait for the runner; the
--      daily park return of M3 keeps running either way.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p2_grading_rotation.implementor.pg17.test.sql):
-- MINGLA-INVARIANT: I-A-LEAD-NEVER-SILENT | issue #4847 | crm_4847_a_lead_raise tells the owner, the rotation's pick, or everyone on the list; it never leaves told empty while a list has people
-- MINGLA-INVARIANT: I-NEXT-UP-BADGE-CAPPED | issue #4847 | work_next_up count is at most 99
--
-- Probe (read-only):
--   After: select crm_history(<a known card id>, 'all', null, null, 50);  -- has at least the card's created row
--          select count(*) from crm_upload_tokens;  -- 0
--          select value from ops_settings where key = 'outreach_runner';  -- {"on": false}
--
-- ROLLBACK (manual): unschedule 'issue_4847_outreach_runner'; drop the
-- triggers added here; restore crm_4847_park_returns, crm_4847_main_icp_regrade,
-- crm_icp_retire, forms_session_make_card and forms_session_finish from
-- 20290114044847, 20290114054847, 20290114024847 and 20290114014847; drop the
-- functions added here; DROP TABLE crm_alerts, ops_saved_views, crm_upload_tokens;
-- delete ops_settings 'outreach_runner'.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_alerts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id   uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline    text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  kind        text NOT NULL CHECK (kind IN ('a_lead','missed_wa_call','park_return','answer_stale','follow_up','grade','task')),
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  due_by      timestamptz,
  dedupe_key  text NOT NULL UNIQUE,
  meta        jsonb NOT NULL DEFAULT '{}',
  notified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  cleared_at  timestamptz,
  cleared_by  text,
  clear_reason text CHECK (clear_reason IS NULL OR char_length(clear_reason) <= 300),
  CHECK ((cleared_at IS NULL) = (cleared_by IS NULL))
);
CREATE INDEX crm_alerts_open ON public.crm_alerts (record_id, pipeline, kind) WHERE cleared_at IS NULL;
CREATE INDEX crm_alerts_open_due ON public.crm_alerts (due_by) WHERE cleared_at IS NULL;

CREATE TABLE public.ops_saved_views (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_email text NOT NULL,
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  params      jsonb NOT NULL CHECK (jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 4096),
  shared      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ops_saved_views_name ON public.ops_saved_views (owner_email, lower(name));

CREATE TABLE public.crm_upload_tokens (
  token_sha256 text PRIMARY KEY CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),   -- only the hash is stored
  record_id    uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,                                       -- 30 days (Q7)
  items        jsonb NOT NULL DEFAULT '[]',
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  used_count   integer NOT NULL DEFAULT 0 CHECK (used_count >= 0)
);

ALTER TABLE public.crm_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_saved_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_upload_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_alerts, public.ops_saved_views, public.crm_upload_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_alerts, public.ops_saved_views, public.crm_upload_tokens TO service_role;

-- The key list widens by one (copied from 20280701204389_issue_4389_native_connect_flag.sql).
ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check,
  ADD CONSTRAINT ops_settings_key_check CHECK (key = ANY (ARRAY['auto_steps','brand_auto_cards','brand_auto_since','marketing_owner',
    'follow_through_since','auto_promo_cards','tap_to_pay_release','auto_card_routes','native_connect_onboarding','cadence_sweep',
    'outreach_runner']));
INSERT INTO public.ops_settings (key, value, updated_by) VALUES ('outreach_runner', '{"on": false}', 'system')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Alert helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_alert_raise(p_record uuid, p_pipeline text, p_kind text, p_title text, p_due timestamptz,
                                            p_dedupe text, p_meta jsonb DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.crm_alerts (record_id, pipeline, kind, title, due_by, dedupe_key, meta)
  VALUES (p_record, p_pipeline, p_kind, left(p_title, 200), p_due, p_dedupe, COALESCE(p_meta, '{}'::jsonb))
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;   -- null: raised before (open or cleared), nothing new
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alert_raise(uuid, text, text, text, timestamptz, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_alert_raise(uuid, text, text, text, timestamptz, text, jsonb) TO service_role;

CREATE FUNCTION public.crm_4847_alert_clear(p_record uuid, p_pipeline text, p_kinds text[], p_by text, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = COALESCE(p_by, 'system'), clear_reason = left(p_reason, 300)
   WHERE a.record_id = p_record AND (p_pipeline IS NULL OR a.pipeline = p_pipeline)
     AND (p_kinds IS NULL OR a.kind = ANY (p_kinds)) AND a.cleared_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alert_clear(uuid, text, text[], text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_alert_clear(uuid, text, text[], text, text) TO service_role;

-- Tells people about an alert through the existing team path: a Mentions row,
-- the admin.team_mention email (sent at once) and, for confirmed staff, the
-- business.team_mention Host app push (the drain holds it 22:00 to 07:00).
CREATE FUNCTION public.crm_4847_alert_notify(p_alert uuid, p_emails text[], p_title text, p_body text) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  a public.crm_alerts; c public.crm_records; v_email text; v_uid uuid; v_mention uuid; v_told text[] := ARRAY[]::text[];
  v_link text; v_title text := left(public.ops_one_line(p_title), 150); v_body text := left(COALESCE(public.ops_one_line(p_body), public.ops_one_line(p_title)), 280);
BEGIN
  SELECT * INTO a FROM public.crm_alerts x WHERE x.id = p_alert;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = a.record_id;
  v_link := 'https://admin.usemingla.com/#/' || c.pipeline || '?card=' || c.id::text;
  FOR v_email IN SELECT DISTINCT lower(btrim(e)) FROM unnest(COALESCE(p_emails, ARRAY[]::text[])) e WHERE btrim(COALESCE(e, '')) <> '' ORDER BY 1 LOOP
    v_uid := NULL;
    SELECT u.id INTO v_uid FROM auth.users u
     WHERE lower(btrim(u.email)) = v_email AND public.issue_3720_active_team_member(u.id)
     ORDER BY u.created_at LIMIT 1;
    CONTINUE WHEN v_uid IS NULL;
    v_mention := NULL;
    INSERT INTO public.team_mentions (source_kind, source_id, actor_user_id, target_user_id, body_excerpt, deep_link, event_kind, push)
    VALUES ('crm_record', p_alert, NULL, v_uid, v_body, v_link, 'alert', true)
    ON CONFLICT (source_kind, source_id, target_user_id) DO NOTHING
    RETURNING id INTO v_mention;
    CONTINUE WHEN v_mention IS NULL;
    INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
    VALUES ('admin.team_mention', v_uid, NULL,
      jsonb_build_object('title', v_title, 'body', v_body, 'mention_id', v_mention, 'source_kind', 'crm_record',
                         'source_id', p_alert, 'deep_link', v_link, 'record_id', c.id, 'record_name', c.name, 'alert_kind', a.kind),
      'admin.team_mention:' || v_mention::text, 'pending')
    ON CONFLICT (idempotency_key) DO NOTHING;
    IF public.team_chat_staff(v_uid) THEN
      INSERT INTO public.notification_outbox (category_key, user_id, country_code, payload, idempotency_key, status)
      VALUES ('business.team_mention', v_uid, NULL,
        jsonb_build_object('source_kind', 'crm_record', 'reason', a.kind, 'mention_id', v_mention, 'source_id', p_alert,
                           'record_id', c.id, 'record_name', c.name, 'deep_link', 'mingla-business://team/mention/' || v_mention::text),
        'business.team_mention:' || v_mention::text, 'pending')
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    v_told := v_told || v_email;
  END LOOP;
  UPDATE public.crm_alerts SET notified_at = clock_timestamp(),
         meta = meta || jsonb_build_object('told', to_jsonb(v_told))
   WHERE id = p_alert;
  RETURN v_told;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alert_notify(uuid, text[], text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_alert_notify(uuid, text[], text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The card's clock and the call-by time
-- ---------------------------------------------------------------------------
-- The time zone of the card's city: Nigeria is Africa/Lagos; a US city by its
-- longitude. Null when the card has no city (or another country).
CREATE FUNCTION public.crm_4847_card_zone(p_record uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE s.country_code
           WHEN 'NG' THEN 'Africa/Lagos'
           WHEN 'US' THEN CASE WHEN s.center_lng >= -87.5 THEN 'America/New_York'
                               WHEN s.center_lng >= -101 THEN 'America/Chicago'
                               WHEN s.center_lng >= -115 THEN 'America/Denver'
                               ELSE 'America/Los_Angeles' END
         END
    FROM public.crm_records c JOIN public.seeding_cities s ON s.id = c.region_id
   WHERE c.id = p_record
$$;
REVOKE ALL ON FUNCTION public.crm_4847_card_zone(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_card_zone(uuid) TO service_role;

CREATE FUNCTION public.crm_4847_card_country(p_record uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.country_code FROM public.crm_records c JOIN public.seeding_cities s ON s.id = c.region_id WHERE c.id = p_record
$$;
REVOKE ALL ON FUNCTION public.crm_4847_card_country(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_card_country(uuid) TO service_role;

-- S22.4: p_minutes of working time from p_arrival, working hours 09:00 to
-- 19:00 Monday to Friday in p_zone. No zone (no city): plain minutes.
CREATE FUNCTION public.crm_4847_call_by(p_arrival timestamptz, p_zone text, p_minutes integer DEFAULT 15) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE v_loc timestamp; d date; t time; v_left interval; v_need interval := make_interval(mins => COALESCE(p_minutes, 15));
BEGIN
  IF p_zone IS NULL THEN RETURN p_arrival + v_need; END IF;
  v_loc := p_arrival AT TIME ZONE p_zone;
  d := v_loc::date; t := v_loc::time;
  IF extract(isodow FROM d) <= 5 AND t >= '09:00' AND t < '19:00' THEN
    v_left := '19:00'::time - t;
    IF v_need <= v_left THEN RETURN (v_loc + v_need) AT TIME ZONE p_zone; END IF;
    v_need := v_need - v_left;
    d := d + 1;
  ELSIF extract(isodow FROM d) <= 5 AND t < '09:00' THEN
    NULL;           -- later this morning
  ELSE
    d := d + 1;     -- after hours or the weekend: the next working morning
  END IF;
  WHILE extract(isodow FROM d) > 5 LOOP d := d + 1; END LOOP;
  RETURN (d + '09:00'::time + v_need) AT TIME ZONE p_zone;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_call_by(timestamptz, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_call_by(timestamptz, text, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. New A leads
-- ---------------------------------------------------------------------------
-- #4847 gate for INVARIANT a-lead-never-silent.
CREATE FUNCTION public.crm_4847_a_lead_raise(p_record uuid, p_pipeline text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  x public.crm_record_pipelines; c public.crm_records; v_actions jsonb; v_minutes integer; v_to text; v_zone text; v_country text;
  v_due timestamptz; v_owner text; v_pick text; v_told text[] := ARRAY[]::text[]; v_alert uuid; v_title text; v_note text;
  v_local text;
BEGIN
  SELECT * INTO x FROM public.crm_record_pipelines p WHERE p.record_id = p_record AND p.pipeline = p_pipeline;
  IF NOT FOUND OR x.grade IS DISTINCT FROM 'A' OR x.parked_until IS NOT NULL THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- S22.3: a NEW lead (arrived in this pipeline in the last 2 hours) with no call logged.
  IF x.joined_at < now() - interval '2 hours' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = p_record AND a.call_outcome IS NOT NULL
               AND a.occurred_at >= x.joined_at AND COALESCE(a.pipeline, p_pipeline) = p_pipeline) THEN
    RETURN NULL;
  END IF;
  SELECT v.grade_actions->'A' INTO v_actions FROM public.grading_rubric_versions v WHERE v.id = x.rubric_version_id;
  v_actions := COALESCE(v_actions, public.grading_4847_default_actions(p_pipeline)->'A');
  v_minutes := COALESCE((v_actions->>'call_by_minutes')::integer, 15);
  v_to := COALESCE(v_actions->'notify'->>'to', 'owner');
  v_zone := public.crm_4847_card_zone(p_record);
  v_country := public.crm_4847_card_country(p_record);
  v_due := public.crm_4847_call_by(x.joined_at, v_zone, v_minutes);

  SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o
   WHERE o.record_id = p_record AND COALESCE(o.pipeline, c.pipeline) = p_pipeline ORDER BY o.is_main DESC, o.added_at LIMIT 1;
  IF v_owner IS NULL THEN
    -- S38.1, S38.8: the next person on the country's list who is on shift.
    v_pick := public.crm_rotation_next(v_country, true);
    IF v_pick IS NOT NULL THEN
      INSERT INTO public.crm_record_owners (record_id, pipeline, owner_email, added_by, added_at)
      VALUES (p_record, p_pipeline, v_pick, 'rotation', clock_timestamp());
      v_owner := v_pick;
    END IF;
  END IF;
  v_told := CASE
    WHEN v_owner IS NULL THEN public.crm_4847_rotation_everyone(v_country)     -- nobody available: the whole list (call 3)
    WHEN v_to = 'none' THEN ARRAY[]::text[]
    WHEN v_to = 'person' THEN ARRAY[lower(btrim(v_actions->'notify'->>'email'))]
    WHEN v_to = 'rotation' THEN public.crm_4847_rotation_everyone(v_country)
    ELSE ARRAY[v_owner] END;

  v_local := CASE WHEN v_zone IS NULL THEN to_char(v_due AT TIME ZONE 'UTC', 'HH24:MI') || ' UTC'
                  ELSE to_char(v_due AT TIME ZONE v_zone, 'Dy HH24:MI') || ' ' || v_zone END;
  v_title := format('New A lead: call %s by %s', c.name, v_local);
  v_alert := public.crm_4847_alert_raise(p_record, p_pipeline, 'a_lead', v_title, v_due,
               format('a_lead:%s:%s:%s', p_record, p_pipeline, (extract(epoch FROM x.joined_at) * 1000000)::bigint),
               jsonb_strip_nulls(jsonb_build_object('owner', v_owner, 'assigned_by_rotation', v_pick IS NOT NULL,
                                                    'up_for_grabs', v_owner IS NULL, 'zone', v_zone, 'country', v_country,
                                                    'arrived_at', x.joined_at)));
  IF v_alert IS NULL THEN RETURN NULL; END IF;
  v_told := public.crm_4847_alert_notify(v_alert, v_told, v_title,
              format('%s is graded A. Call them by %s.%s', c.name, v_local,
                     CASE WHEN v_owner IS NULL THEN ' Nobody is on shift, so it is Up for grabs: pick it up.' ELSE '' END));
  v_note := format('New A lead. Call by %s.', v_local)
         || CASE WHEN v_pick IS NOT NULL THEN format(' Given to %s by the lead rotation.', public.ops_name(v_pick)) ELSE '' END
         || CASE WHEN v_owner IS NULL THEN ' Nobody on the lead rotation is on shift: Up for grabs.' ELSE '' END
         || CASE WHEN cardinality(v_told) > 0
                 THEN ' Told: ' || (SELECT string_agg(public.ops_name(t), ', ' ORDER BY t) FROM unnest(v_told) t) || '.'
                 ELSE ' Nobody to tell yet: fill the lead rotation in Work › Settings.' END;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', NULL, 'system', left(v_note, 4000), clock_timestamp(), clock_timestamp(), p_pipeline);
  RETURN v_alert;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_a_lead_raise(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_a_lead_raise(uuid, text) TO service_role;

-- The pipeline row changed: a new A raises the lead; a grade clears Grade items;
-- a drop from A clears the A lead; a new park clears Back from park; Lost or
-- Stopped clears everything open on that pipeline.
CREATE FUNCTION public.crm_4847_alerts_on_pipeline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.grade IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.grade IS NULL) THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, ARRAY['grade'], COALESCE(NEW.graded_by, 'system'), 'Graded.');
  END IF;
  IF NEW.grade = 'A' AND (TG_OP = 'INSERT' OR OLD.grade IS DISTINCT FROM 'A') THEN
    PERFORM public.crm_4847_a_lead_raise(NEW.record_id, NEW.pipeline);
  ELSIF TG_OP = 'UPDATE' AND OLD.grade = 'A' AND NEW.grade IS DISTINCT FROM 'A' THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, ARRAY['a_lead'], COALESCE(NEW.graded_by, 'system'), 'No longer graded A.');
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.parked_until IS NOT NULL AND OLD.parked_until IS NULL THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, ARRAY['park_return','a_lead'], COALESCE(NEW.parked_by, 'system'), 'Parked.');
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.stage IN ('lost','passed') AND OLD.stage IS DISTINCT FROM NEW.stage THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, NULL, 'system', 'The card closed.');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alerts_on_pipeline() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_alerts_on_pipeline AFTER INSERT OR UPDATE OF grade, parked_until, stage ON public.crm_record_pipelines
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_alerts_on_pipeline();

-- A call outcome clears the A lead; any outbound touch or call answers Back
-- from park and a follow-up.
CREATE FUNCTION public.crm_4847_alerts_on_touch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.call_outcome IS NOT NULL THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, ARRAY['a_lead'], COALESCE(NEW.actor_email, 'system'),
              'Call logged: ' || replace(NEW.call_outcome, '_', ' ') || '.');
  END IF;
  IF NEW.direction = 'outbound' OR NEW.call_outcome IS NOT NULL THEN
    PERFORM public.crm_4847_alert_clear(NEW.record_id, NEW.pipeline, ARRAY['park_return','follow_up'], COALESCE(NEW.actor_email, 'system'),
              'Got back in touch (' || NEW.channel || ').');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alerts_on_touch() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_alerts_on_touch AFTER INSERT ON public.crm_activity
  FOR EACH ROW WHEN (NEW.kind = 'touch') EXECUTE FUNCTION public.crm_4847_alerts_on_touch();

-- A question asked again clears its "answer gone stale" item.
CREATE FUNCTION public.crm_4847_alerts_on_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.confirmed AND (NEW.expires_at IS NULL OR NEW.expires_at > now()) THEN
    UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = COALESCE(NEW.answered_by, 'system'), clear_reason = 'Asked again.'
     WHERE a.record_id = NEW.record_id AND a.pipeline = NEW.pipeline AND a.kind = 'answer_stale' AND a.cleared_at IS NULL
       AND a.meta->>'question_id' = NEW.question_id::text;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_alerts_on_answer() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_alerts_on_answer AFTER INSERT OR UPDATE ON public.crm_grade_answers
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_alerts_on_answer();

-- ---------------------------------------------------------------------------
-- 5. The runner's steps
-- ---------------------------------------------------------------------------
-- (b) Parked cards come back. Copied from 20290114044847_issue_4847_m3_record_pipelines.sql;
-- #4847 M10: the card's owner gets a Next up item (park_return) instead of
-- next_action/due_on (the M3 [TRANSITIONAL] exit). From the third return it
-- asks "Park again or Lost" (Q9).
CREATE OR REPLACE FUNCTION public.crm_4847_park_returns() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; v_n integer := 0; v_today date := public.ops_today(NULL);
BEGIN
  FOR r IN SELECT x.record_id, x.pipeline, x.park_rounds, x.parked_at FROM public.crm_record_pipelines x
            JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
           WHERE x.parked_until IS NOT NULL AND x.parked_until <= v_today
           ORDER BY x.parked_until, x.record_id FOR UPDATE OF x SKIP LOCKED LOOP
    UPDATE public.crm_record_pipelines SET parked_until = NULL, parked_reason = NULL WHERE record_id = r.record_id AND pipeline = r.pipeline;
    PERFORM public.crm_4847_alert_raise(r.record_id, r.pipeline, 'park_return',
      CASE WHEN r.park_rounds >= 2 THEN 'Back from park again: park again or mark Lost' ELSE 'Back from park: get back in touch' END,
      now(), format('park_return:%s:%s:%s', r.record_id, r.pipeline, (extract(epoch FROM r.parked_at) * 1000000)::bigint),
      jsonb_build_object('park_rounds', r.park_rounds, 'ask_park_or_lost', r.park_rounds >= 2));
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.record_id, 'note', NULL, 'system',
            CASE WHEN r.park_rounds >= 2 THEN 'Back from park (round ' || r.park_rounds || '). Park again or mark Lost.'
                 ELSE 'Back from park.' END, clock_timestamp(), clock_timestamp(), r.pipeline);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

-- (c) The A-lead sweep: an A that arrived in the last 2 hours with no alert
-- yet and no call logged (a grade written with triggers off, or a failed
-- notice) gets one now. The trigger raises it at once in every normal path.
CREATE FUNCTION public.crm_4847_a_lead_sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; v_n integer := 0;
BEGIN
  FOR r IN SELECT x.record_id, x.pipeline FROM public.crm_record_pipelines x
            JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
           WHERE x.grade = 'A' AND x.joined_at >= now() - interval '2 hours' AND x.parked_until IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.crm_alerts a WHERE a.record_id = x.record_id AND a.pipeline = x.pipeline AND a.kind = 'a_lead')
           ORDER BY x.joined_at LOOP
    IF public.crm_4847_a_lead_raise(r.record_id, r.pipeline) IS NOT NULL THEN v_n := v_n + 1; END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_a_lead_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_a_lead_sweep() TO service_role;

-- (d) S22.5: answers gone stale on the questions the card's rubric asks become
-- "Ask again" items (open cards only; the grade stays until it is asked).
CREATE FUNCTION public.crm_4847_stale_answers() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record; v_n integer := 0;
BEGIN
  FOR r IN SELECT a.record_id, a.pipeline, a.question_id, a.expires_at, q.key, q.call_wording
             FROM public.crm_grade_answers a
             JOIN public.grading_questions q ON q.id = a.question_id
             JOIN public.crm_record_pipelines x ON x.record_id = a.record_id AND x.pipeline = a.pipeline
             JOIN public.crm_records c ON c.id = a.record_id AND c.deleted_at IS NULL
             JOIN public.grading_rubric_versions v ON v.id = x.rubric_version_id
            WHERE a.confirmed AND a.expires_at IS NOT NULL AND a.expires_at <= now()
              AND x.parked_until IS NULL AND x.stage NOT IN ('lost','passed')
              AND EXISTS (SELECT 1 FROM jsonb_array_elements(v.questions) e WHERE e->>'question_id' = a.question_id::text)
            ORDER BY a.expires_at LIMIT 500 LOOP
    IF public.crm_4847_alert_raise(r.record_id, r.pipeline, 'answer_stale', 'Ask again: ' || r.call_wording, now(),
         format('answer_stale:%s:%s:%s:%s', r.record_id, r.pipeline, r.question_id, extract(epoch FROM r.expires_at)::bigint),
         jsonb_build_object('question_id', r.question_id, 'question', r.key)) IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_stale_answers() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_stale_answers() TO service_role;

-- One step per call (the edge function calls each in its own transaction).
CREATE FUNCTION public.outreach_runner_step(p_step text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_on boolean; v_n integer;
BEGIN
  SELECT COALESCE((s.value->>'on')::boolean, false) INTO v_on FROM public.ops_settings s WHERE s.key = 'outreach_runner';
  IF NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('step', p_step, 'skipped', 'off');
  END IF;
  v_n := CASE p_step
           WHEN 'unpark' THEN public.crm_4847_park_returns()
           WHEN 'a_leads' THEN public.crm_4847_a_lead_sweep()
           WHEN 'stale_answers' THEN public.crm_4847_stale_answers()
         END;
  IF v_n IS NULL THEN
    RAISE EXCEPTION 'invalid_step: The runner steps are unpark, a_leads and stale_answers.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('step', p_step, 'done', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_runner_step(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_runner_step(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Grade items: ICP moves and "Send to owners"
-- ---------------------------------------------------------------------------
-- Copied from 20290114024847_issue_4847_m1_icps_table.sql; #4847 M10: each
-- moved card that the new rubric leaves ungraded gets a Grade item (S26.10,
-- SC-10; the M1 [TRANSITIONAL] exit). The re-grade itself is M4's trigger.
CREATE OR REPLACE FUNCTION public.crm_icp_retire(p_pipeline text, p_id text, p_move_to text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_reason text; v_old public.crm_icps; v_users text[]; v_moved integer := 0; r record; v_ids uuid[] := ARRAY[]::uuid[];
  v_label text;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO v_old FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_old.retired_at IS NOT NULL THEN
    RAISE EXCEPTION '%', format('invalid_icp: %s is not an ICP in use for %s.', p_id, p_pipeline) USING ERRCODE = '22023';
  END IF;
  -- S26.7: never while a form or the scheduler points at it.
  v_users := public.crm_icp_users(p_pipeline, p_id);
  IF cardinality(v_users) > 0 THEN
    RAISE EXCEPTION '%', format('icp_in_use: %s is used by %s. Point them at another ICP first.', v_old.label, array_to_string(v_users, ', '))
      USING ERRCODE = '22023', DETAIL = array_to_string(v_users, '; ');
  END IF;
  IF p_move_to IS NOT NULL THEN
    IF p_move_to = p_id OR NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_move_to AND i.retired_at IS NULL) THEN
      RAISE EXCEPTION '%', format('invalid_icp: %s is not another ICP in use for %s.', p_move_to, p_pipeline) USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id <> p_id AND i.retired_at IS NULL) THEN
    RAISE EXCEPTION 'last_icp: A pipeline keeps at least one ICP.' USING ERRCODE = '22023';
  END IF;

  IF p_move_to IS NOT NULL THEN
    -- S26.10: the cards move to the other ICP. The home main goes through
    -- crm_records.icp (its mirror moves the main row).
    FOR r IN SELECT x.record_id, x.is_main, c.pipeline AS home
               FROM public.crm_record_icps x JOIN public.crm_records c ON c.id = x.record_id
              WHERE x.pipeline = p_pipeline AND x.icp = p_id
              ORDER BY x.record_id FOR UPDATE OF x LOOP
      IF r.is_main AND r.home = p_pipeline THEN
        UPDATE public.crm_records SET icp = p_move_to, updated_by = v.actor_email, updated_at = clock_timestamp() WHERE id = r.record_id;
      ELSIF r.is_main THEN
        UPDATE public.crm_record_icps SET is_main = false WHERE record_id = r.record_id AND pipeline = p_pipeline AND icp = p_id;
        INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
        VALUES (r.record_id, p_pipeline, p_move_to, true, v.actor_email)
        ON CONFLICT (record_id, pipeline, icp) DO UPDATE SET is_main = true;
      ELSE
        INSERT INTO public.crm_record_icps (record_id, pipeline, icp, is_main, added_by)
        VALUES (r.record_id, p_pipeline, p_move_to, false, v.actor_email) ON CONFLICT DO NOTHING;
      END IF;
      DELETE FROM public.crm_record_icps WHERE record_id = r.record_id AND pipeline = p_pipeline AND icp = p_id;
      IF r.is_main THEN v_ids := v_ids || r.record_id; END IF;   -- #4847 M10
      v_moved := v_moved + 1;
    END LOOP;
    UPDATE public.crm_targets t SET icp = p_move_to, updated_by = v.actor_email, updated_at = now()
     WHERE t.pipeline = p_pipeline AND t.icp = p_id
       AND NOT EXISTS (SELECT 1 FROM public.crm_targets o WHERE o.pipeline = t.pipeline AND o.region_id = t.region_id AND o.icp = p_move_to);
    INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
    VALUES (p_pipeline, p_id, 'move_cards', NULL, jsonb_build_object('move_to', p_move_to, 'cards', v_moved), v.actor_email, v.via, v_reason);
    -- #4847 M10: each moved card that is not graded on its new rubric goes to
    -- its owner's Next up under Grade.
    SELECT i.label INTO v_label FROM public.crm_icps i WHERE i.pipeline = p_pipeline AND i.id = p_move_to;
    PERFORM public.crm_4847_alert_raise(x.record_id, p_pipeline, 'grade', format('Grade on the new ICP: %s', v_label), now(),
              format('grade:icp_move:%s:%s:%s', x.record_id, p_pipeline, p_move_to), jsonb_build_object('icp', p_move_to, 'from_icp', p_id))
      FROM public.crm_record_pipelines x
     WHERE x.record_id = ANY (v_ids) AND x.pipeline = p_pipeline AND x.grade IS NULL;
  END IF;

  UPDATE public.crm_icps SET retired_at = now(), retired_by = v.actor_email, retire_reason = v_reason
   WHERE pipeline = p_pipeline AND id = p_id;
  INSERT INTO public.crm_icp_events (pipeline, icp_id, action, before, after, actor_email, via, reason)
  VALUES (p_pipeline, p_id, 'retire', jsonb_build_object('label', v_old.label), jsonb_build_object('retired', true), v.actor_email, v.via, v_reason);
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.icp_retire', 'crm_icp', p_pipeline || ':' || p_id,
    jsonb_strip_nulls(jsonb_build_object('move_to', p_move_to, 'cards_moved', v_moved)), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'id', p_id, 'retired', true, 'cards_moved', v_moved,
                            'icps', public.crm_4847_icps_json(p_pipeline));
END;
$$;

-- S8.19, S8.22: send the ungraded cards of a stage to their owners' Next up
-- (Grade items); cards with no owner show in Up for grabs.
CREATE FUNCTION public.grading_send_to_owners(p_pipeline text, p_stage text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_n integer := 0;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  PERFORM public.crm_4847_check_pipeline(p_pipeline);
  v_reason := public.crm_4847_reason(p_reason);
  IF NOT EXISTS (SELECT 1 FROM public.crm_stages s WHERE s.pipeline = p_pipeline AND s.id = p_stage) THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a %s stage.', COALESCE(p_stage, '(none)'), p_pipeline) USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_n FROM (
    SELECT public.crm_4847_alert_raise(x.record_id, x.pipeline, 'grade',
             CASE WHEN i.icp IS NULL THEN 'Pick an ICP, then grade' ELSE 'Grade this card' END, now(),
             format('grade:send:%s:%s:%s', x.record_id, x.pipeline, public.ops_today(NULL)),
             jsonb_build_object('sent_by', v.actor_email, 'reason', v_reason)) AS id
      FROM public.crm_record_pipelines x
      JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL
      LEFT JOIN public.crm_record_icps i ON i.record_id = x.record_id AND i.pipeline = x.pipeline AND i.is_main
     WHERE x.pipeline = p_pipeline AND x.stage = p_stage AND x.grade IS NULL) s
   WHERE s.id IS NOT NULL;
  PERFORM public.crm_4847_audit(v.actor_email, 'grading.send_to_owners', 'crm_pipeline', p_pipeline,
    jsonb_build_object('stage', p_stage, 'cards', v_n), v_reason);
  RETURN jsonb_build_object('pipeline', p_pipeline, 'stage', p_stage, 'sent', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.grading_send_to_owners(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grading_send_to_owners(text, text, text) TO authenticated, service_role;

-- A person marks a Next up item done (or dismisses it, with a word why).
CREATE FUNCTION public.crm_alert_clear(p_alert uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.crm_alerts;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO a FROM public.crm_alerts x WHERE x.id = p_alert FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That item is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', a.record_id, v.actor_email, v.via);
  IF a.cleared_at IS NOT NULL THEN
    RETURN jsonb_build_object('id', a.id, 'cleared', true, 'changed', false);
  END IF;
  UPDATE public.crm_alerts SET cleared_at = clock_timestamp(), cleared_by = v.actor_email,
         clear_reason = left(NULLIF(btrim(COALESCE(p_reason, '')), ''), 300)
   WHERE id = p_alert;
  RETURN jsonb_build_object('id', a.id, 'cleared', true, 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_alert_clear(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_alert_clear(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Unfinished forms: the follow-up is a Next up item (the M11 exit)
-- ---------------------------------------------------------------------------
-- Copied from 20290114014847_issue_4847_m11_unfinished_forms_fix.sql; #4847 M10
-- edits marked. The owner rule is unchanged: the form's routing owner on the
-- team, else nobody (Up for grabs). The lead rotation needs the card's city
-- (Seth, Q4), which an unfinished form never has.
CREATE OR REPLACE FUNCTION public.forms_session_make_card(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.form_sessions;
  f public.forms;
  v_def jsonb;
  v_owner jsonb;
  v_pick text;
  v_pipeline text;
  v_answers text;
  v_due timestamptz;
  v_idents jsonb := '[]'::jsonb;
  v_fields jsonb;
  v_res jsonb;
  v_rec uuid;
  v_name text;
  v_next text;
BEGIN
  SELECT * INTO s FROM public.form_sessions x WHERE x.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.crm_record_id IS NOT NULL AND s.outcome IN ('card_made', 'card_found') THEN RETURN s.crm_record_id; END IF;
  SELECT * INTO f FROM public.forms x WHERE x.id = s.form_id;
  SELECT definition INTO v_def FROM public.form_versions v WHERE v.id = s.form_version_id;
  v_pipeline := CASE WHEN f.audience = 'creator' THEN 'creators' ELSE 'hosts' END;

  -- Owner: the form's routing owner (a person, or the next in its round
  -- robin); otherwise NOBODY (Up for grabs), and only a team member.
  v_owner := v_def->'routing'->'owner';
  IF v_owner->>'mode' = 'person' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    v_pick := lower(btrim(v_owner->'emails'->>0));
  ELSIF v_owner->>'mode' = 'round_robin' AND jsonb_typeof(v_owner->'emails') = 'array' THEN
    INSERT INTO public.form_owner_rotation (form_id, owner_email)
    SELECT s.form_id, lower(btrim(e)) FROM jsonb_array_elements_text(v_owner->'emails') e
    ON CONFLICT DO NOTHING;
    SELECT r.owner_email INTO v_pick FROM public.form_owner_rotation r
     WHERE r.form_id = s.form_id
       AND r.owner_email IN (SELECT lower(btrim(e)) FROM jsonb_array_elements_text(v_owner->'emails') e)
     ORDER BY r.last_assigned_at NULLS FIRST, r.owner_email
     LIMIT 1 FOR UPDATE;
    UPDATE public.form_owner_rotation SET last_assigned_at = clock_timestamp()
     WHERE form_id = s.form_id AND owner_email = v_pick;
  END IF;
  IF v_pick IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_pick) THEN
    v_pick := NULL;
  END IF;

  SELECT string_agg(format('- %s: %s', COALESCE(fl->>'label', fl->>'key'),
           CASE jsonb_typeof(s.answers->(fl->>'key'))
             WHEN 'string' THEN s.answers->>(fl->>'key')
             WHEN 'array' THEN (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(s.answers->(fl->>'key')) x)
             WHEN 'object' THEN COALESCE(s.answers->(fl->>'key')->>'label', s.answers->(fl->>'key')->>'url',
                                         s.answers->(fl->>'key')->>'from', (s.answers->(fl->>'key'))::text)
             ELSE s.answers->>(fl->>'key') END), E'\n' ORDER BY o)
    INTO v_answers
    FROM jsonb_array_elements(v_def->'fields') WITH ORDINALITY AS t(fl, o)
   WHERE s.answers ? (fl->>'key');

  -- #4847 M10: due within two hours (it was a date on the card).
  v_due := now() + interval '2 hours';
  v_next := CASE WHEN s.phone_e164 IS NOT NULL
                 THEN format('WhatsApp them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count)
                 ELSE format('Email them: they stopped the %s form at step %s of %s', f.name, s.answered_count, s.field_count) END;

  IF s.phone_e164 IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'phone', 'value', s.phone_e164));
  END IF;
  IF s.email IS NOT NULL THEN
    v_idents := v_idents || jsonb_build_array(jsonb_build_object('kind', 'email', 'value', s.email));
  END IF;
  -- #4847 M10: no next_action or due_on on the card; the follow-up is a Next up item below.
  v_fields := jsonb_build_object(
    'name', s.name,
    'source', 'unfinished_form',
    'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END,
    'contact', COALESCE(s.email, s.phone_e164),
    'owners', CASE WHEN v_pick IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_pick) END,
    'identifiers', v_idents);
  v_res := public.crm_record_create_core(v_pipeline, v_fields, 'system@usemingla.com', 'system');
  IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
    v_name := left(format('%s (%s)', s.name, COALESCE(s.phone_e164, s.email)), 160);
    v_res := public.crm_record_create_core(v_pipeline, v_fields || jsonb_build_object('name', v_name), 'system@usemingla.com', 'system');
  END IF;

  IF v_res->>'status' = 'created' THEN
    v_rec := (v_res->'record'->>'id')::uuid;
    UPDATE public.crm_records SET source_detail = jsonb_strip_nulls(jsonb_build_object(
        'form_key', f.key, 'form_session_id', s.id, 'page_path', s.page_path,
        'utm_source', s.utm_source, 'utm_medium', s.utm_medium, 'utm_campaign', s.utm_campaign,
        'utm_content', s.utm_content, 'utm_term', s.utm_term))
     WHERE id = v_rec;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
    VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
            left(format(E'Started the form ''%s'' on %s and stopped at step %s of %s. They have not sent it.\n\nWhat they answered:\n%s',
                        f.name, s.page_path, s.answered_count, s.field_count, COALESCE(v_answers, '- nothing else yet')), 4000),
            now(), now());
    -- #4847 M10: the follow-up, in the owner's Next up (Up for grabs with no owner).
    PERFORM public.crm_4847_alert_raise(v_rec, v_pipeline, 'follow_up', v_next, v_due,
              'follow_up:form_session:' || s.id::text, jsonb_build_object('form_key', f.key, 'form_session_id', s.id,
                                                                          'channel', CASE WHEN s.phone_e164 IS NOT NULL THEN 'whatsapp' ELSE 'email' END));
    UPDATE public.form_sessions SET crm_record_id = v_rec, card_made_at = now(), outcome = 'card_made', last_error = NULL
     WHERE id = s.id;
    RETURN v_rec;
  END IF;

  v_rec := NULLIF(v_res->'existing'->>'id', '')::uuid;
  IF v_rec IS NULL THEN
    RAISE EXCEPTION 'forms_session_make_card: the pipeline did not take the card (%).', COALESCE(v_res->>'status', 'no answer')
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
  VALUES (v_rec, 'note', 'forms@usemingla.com', left('form-' || f.key, 40),
          left(format('Started the form ''%s'' on %s and stopped at %s of %s.', f.name, s.page_path, s.answered_count, s.field_count), 4000),
          now(), now());
  UPDATE public.form_sessions SET crm_record_id = v_rec, outcome = 'card_found', last_error = NULL WHERE id = s.id;
  RETURN v_rec;
END;
$$;
COMMENT ON FUNCTION public.forms_session_make_card(uuid) IS
  '#4847: an unfinished session becomes a Hosts (or Creators) pipeline card at New lead, source unfinished_form, with a follow_up Next up item. Owner: the form''s routing owner when on the team, else nobody (Up for grabs). Never a Work card, never a hard-coded person.';

-- Copied from 20290114014847_issue_4847_m11_unfinished_forms_fix.sql; #4847 M10:
-- a submit clears the session's follow_up item (it cleared next_action before).
CREATE OR REPLACE FUNCTION public.forms_session_finish(p_key uuid, p_submission_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sub public.form_submissions;
  v_n integer := 0;
  r record;
  v_body text := format('Finished the form at %s UTC.', to_char(now() AT TIME ZONE 'UTC', 'FMDD Mon YYYY HH24:MI'));
BEGIN
  SELECT * INTO v_sub FROM public.form_submissions s WHERE s.id = p_submission_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR r IN
    UPDATE public.form_sessions s SET
      status = 'finished', submission_id = v_sub.id, finished_at = now(), last_activity_at = now(),
      came_back = s.came_back OR s.status = 'unfinished' OR s.session_key <> p_key
     WHERE s.form_id = v_sub.form_id AND s.status IN ('open','unfinished','expired')
       AND (s.session_key = p_key
            OR (s.created_at > now() - interval '7 days'
                AND ((v_sub.phone_e164 IS NOT NULL AND s.phone_e164 = v_sub.phone_e164) OR s.email = v_sub.email)))
    RETURNING s.id, s.work_card_id, s.crm_record_id, s.outcome
  LOOP
    v_n := v_n + 1;
    IF r.work_card_id IS NOT NULL THEN
      PERFORM public.forms_session_close_card(r.work_card_id, v_body);
    END IF;
    IF r.crm_record_id IS NOT NULL AND r.outcome = 'card_made' THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at)
      VALUES (r.crm_record_id, 'note', 'forms@usemingla.com', 'system', v_body, now(), now());
      UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'They finished the form.'
       WHERE a.dedupe_key = 'follow_up:form_session:' || r.id::text AND a.cleared_at IS NULL;   -- #4847 M10
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Next up (S2, S15.1, S22.3, S22.5)
-- ---------------------------------------------------------------------------
-- The card fields every Next up row shows (S2.14).
CREATE FUNCTION public.crm_4847_row(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'record_id', c.id, 'pipeline', p_pipeline, 'name', c.name, 'stage', x.stage,
    'stage_label', public.crm_stage_def(p_pipeline, x.stage)->>'label',
    'grade', x.grade, 'grade_source', x.grade_source,
    'icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = c.id AND i.pipeline = p_pipeline AND i.is_main),
    'city', (SELECT s.name FROM public.seeding_cities s WHERE s.id = c.region_id),
    'source', c.source,
    'owners', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', o.owner_email, 'name', public.ops_name(o.owner_email), 'main', o.is_main)
                                         ORDER BY o.is_main DESC, o.added_at)
                          FROM public.crm_record_owners o WHERE o.record_id = c.id AND COALESCE(o.pipeline, c.pipeline) = p_pipeline), '[]'::jsonb))
  FROM public.crm_records c JOIN public.crm_record_pipelines x ON x.record_id = c.id AND x.pipeline = p_pipeline
  WHERE c.id = p_record
$$;
REVOKE ALL ON FUNCTION public.crm_4847_row(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_row(uuid, text) TO service_role;

-- p_scope: 'mine' (default; p_owner ignored), 'person' (p_owner) or 'team'.
-- Up for grabs is everyone's, whatever the scope. "count" is the sidebar
-- badge: the viewer's own items due today or overdue, at most 99 (S1.1, SC-3).
-- VOLATILE only because it fills two ON COMMIT DROP temp tables; it changes
-- no table. #4847 gate for INVARIANT next-up-badge-capped.
CREATE FUNCTION public.work_next_up(p_owner text DEFAULT NULL, p_scope text DEFAULT 'mine') RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record; v_scope text := COALESCE(p_scope, 'mine'); v_who text; v_zone text; v_today date; v_now timestamptz := now();
  v_week_end date; v_sections jsonb := '[]'::jsonb; v_badge integer; v_items jsonb; v_key text; v_title text; v_verb text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_scope NOT IN ('mine', 'person', 'team') THEN
    RAISE EXCEPTION 'invalid_scope: Show mine, a person''s or the team''s.' USING ERRCODE = '22023';
  END IF;
  v_who := CASE v_scope WHEN 'mine' THEN v.actor_email WHEN 'person' THEN lower(btrim(COALESCE(p_owner, ''))) END;
  IF v_scope = 'person' AND v_who = '' THEN
    RAISE EXCEPTION 'invalid_owner: Pick the person.' USING ERRCODE = '22023';
  END IF;
  SELECT s.time_zone INTO v_zone FROM public.outreach_person_settings s WHERE s.email = v.actor_email;
  v_zone := COALESCE(v_zone, 'Africa/Lagos');
  v_today := (v_now AT TIME ZONE v_zone)::date;
  v_week_end := v_today + (7 - extract(isodow FROM v_today)::integer);

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_items (section text, item jsonb, due timestamptz, mine boolean, ord integer) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_items;

  -- Open pipeline rows with their owners (one place for "whose is it").
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.w4847_rows (record_id uuid, pipeline text, stage text, grade text, parked boolean,
                                                      review text, owners text[], icp text, region uuid, brand uuid, went_live timestamptz,
                                                      due_on date, home boolean) ON COMMIT DROP;
  TRUNCATE pg_temp.w4847_rows;
  INSERT INTO pg_temp.w4847_rows
  SELECT x.record_id, x.pipeline, x.stage, x.grade, x.parked_until IS NOT NULL, x.review_state,
         COALESCE((SELECT array_agg(o.owner_email) FROM public.crm_record_owners o
                    WHERE o.record_id = x.record_id AND COALESCE(o.pipeline, c.pipeline) = x.pipeline), ARRAY[]::text[]),
         (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = x.record_id AND i.pipeline = x.pipeline AND i.is_main),
         c.region_id, c.brand_id, c.went_live_at, CASE WHEN x.is_home THEN c.due_on END, x.is_home
    FROM public.crm_record_pipelines x
    JOIN public.crm_records c ON c.id = x.record_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
   WHERE x.stage NOT IN ('lost','passed');

  -- Open alerts, placed in their section.
  INSERT INTO pg_temp.w4847_items
  SELECT CASE a.kind WHEN 'a_lead' THEN 'new_a_leads' WHEN 'grade' THEN 'grade' WHEN 'answer_stale' THEN 'answers_stale'
                     WHEN 'park_return' THEN 'back_from_park' ELSE 'follow_ups' END,
         public.crm_4847_row(a.record_id, a.pipeline) || jsonb_build_object(
           'alert_id', a.id, 'kind', a.kind, 'what', a.title, 'due', a.due_by,
           'verb', CASE a.kind WHEN 'a_lead' THEN 'call' WHEN 'grade' THEN CASE WHEN r.icp IS NULL THEN 'pick_icp' ELSE 'grade' END
                               WHEN 'answer_stale' THEN 'ask_again' WHEN 'follow_up' THEN 'follow_up' ELSE 'open' END,
           'meta', a.meta - 'told'),
         a.due_by,
         v_who IS NULL OR v_who = ANY (r.owners),
         CASE a.kind WHEN 'a_lead' THEN 1 ELSE 5 END
    FROM public.crm_alerts a JOIN pg_temp.w4847_rows r ON r.record_id = a.record_id AND r.pipeline = a.pipeline
   WHERE a.cleared_at IS NULL;

  -- S2.2: demos whose time has passed with no outcome (must clear in 2 hours).
  INSERT INTO pg_temp.w4847_items
  SELECT 'set_outcome', public.crm_4847_row(d.record_id, 'hosts') || jsonb_build_object(
           'kind', 'demo_outcome', 'booking_id', k.id, 'what', 'Set the demo outcome', 'due', k.call_at + interval '2 hours', 'verb', 'set_outcome'),
         k.call_at + interval '2 hours', v_who IS NULL OR v_who = ANY (r.owners), 2
    FROM public.crm_record_demos d
    JOIN public.book_call_leads k ON k.id = d.booking_id
    JOIN pg_temp.w4847_rows r ON r.record_id = d.record_id AND r.pipeline = 'hosts'
   WHERE d.outcome IS NULL AND k.call_at <= v_now AND k.status NOT IN ('cancelled','declined');

  -- S2.3, S22.1: cards with no grade that have left review (new leads after the
  -- cut-over), unless an item already asks; "Pick an ICP" when there is none.
  INSERT INTO pg_temp.w4847_items
  SELECT 'grade', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'grade', 'what', CASE WHEN r.icp IS NULL THEN 'Pick an ICP, then grade' ELSE 'Grade this card' END,
           'due', NULL, 'verb', CASE WHEN r.icp IS NULL THEN 'pick_icp' ELSE 'grade' END),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 5
    FROM pg_temp.w4847_rows r
   WHERE r.grade IS NULL AND NOT r.parked AND r.review IS DISTINCT FROM 'needs_review'
     AND NOT EXISTS (SELECT 1 FROM pg_temp.w4847_items i WHERE i.section = 'grade'
                      AND (i.item->>'record_id')::uuid = r.record_id AND i.item->>'pipeline' = r.pipeline);

  -- S2.4: Reaching out with the next call today or earlier, not parked.
  INSERT INTO pg_temp.w4847_items
  SELECT 'calls_due', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'call', 'what', COALESCE((SELECT c.next_action FROM public.crm_records c WHERE c.id = r.record_id), 'Call them'),
           'due', r.due_on, 'verb', 'call'),
         (r.due_on + time '23:59') AT TIME ZONE v_zone, v_who IS NULL OR v_who = ANY (r.owners), 3
    FROM pg_temp.w4847_rows r
   WHERE r.stage = 'contacted' AND r.home AND NOT r.parked AND r.due_on IS NOT NULL AND r.due_on <= v_today;

  -- S2.5: Setting up cards, to build or check.
  INSERT INTO pg_temp.w4847_items
  SELECT 'build_setup', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'setup', 'what', 'Build or check their setup', 'due', NULL, 'verb', 'open'),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 6
    FROM pg_temp.w4847_rows r
   WHERE r.pipeline = 'hosts' AND r.stage = 'setup' AND NOT r.parked;

  -- S2.6: Live at day 7 or later with no paid order; Selling with no sale in 60 days.
  INSERT INTO pg_temp.w4847_items
  SELECT 'live_not_selling', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', CASE WHEN r.stage = 'live' THEN 'live_not_selling' ELSE 'at_risk' END,
           'what', CASE WHEN r.stage = 'live' THEN format('Live %s days, nothing paid yet', (v_today - (r.went_live AT TIME ZONE v_zone)::date))
                        ELSE 'No sale in 60 days' END,
           'due', NULL, 'verb', 'call'),
         NULL, v_who IS NULL OR v_who = ANY (r.owners), 7
    FROM pg_temp.w4847_rows r
   WHERE r.pipeline = 'hosts' AND NOT r.parked AND r.brand IS NOT NULL
     AND ((r.stage = 'live' AND r.went_live IS NOT NULL AND r.went_live <= v_now - interval '7 days'
           AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                            WHERE e.brand_id = r.brand AND o.payment_status IN ('paid','partial_refund')))
       OR (r.stage = 'selling'
           AND NOT EXISTS (SELECT 1 FROM public.orders o JOIN public.events e ON e.id = o.event_id
                            WHERE e.brand_id = r.brand AND o.payment_status IN ('paid','partial_refund')
                              AND o.created_at >= v_now - interval '60 days')));

  -- S15.1: Up for grabs (owner is nobody), oldest first; any open item on such a
  -- card shows here, else the card itself. Cards still in Needs review wait for it.
  INSERT INTO pg_temp.w4847_items
  SELECT 'up_for_grabs', public.crm_4847_row(r.record_id, r.pipeline) || jsonb_build_object(
           'kind', 'unowned', 'what', COALESCE((SELECT a.title FROM public.crm_alerts a WHERE a.record_id = r.record_id AND a.pipeline = r.pipeline
                                                  AND a.cleared_at IS NULL ORDER BY a.due_by NULLS LAST LIMIT 1), 'Nobody owns this card'),
           'due', NULL, 'verb', 'pick_up', 'arrived_at', x.joined_at),
         NULL, false, 0
    FROM pg_temp.w4847_rows r JOIN public.crm_record_pipelines x ON x.record_id = r.record_id AND x.pipeline = r.pipeline
   WHERE cardinality(r.owners) = 0 AND NOT r.parked AND r.review IS DISTINCT FROM 'needs_review';

  -- S2.7: the person's Work cards due this week (person scopes only).
  IF v_who IS NOT NULL THEN
    INSERT INTO pg_temp.w4847_items
    SELECT 'work_cards_due', jsonb_build_object('kind', 'work_card', 'card_id', w.id, 'number', w.number, 'name', w.title,
             'what', 'Work card #' || w.number, 'due', w.due_on, 'status', w.status, 'verb', 'open',
             'hosts', (SELECT count(*) FROM public.ops_work_links l WHERE l.card_id = w.id AND l.kind = 'host')),
           (w.due_on + time '23:59') AT TIME ZONE v_zone, true, 8
      FROM public.ops_work_cards w
     WHERE w.archived_at IS NULL AND w.status IN ('todo','doing') AND w.due_on IS NOT NULL AND w.due_on <= v_week_end
       AND EXISTS (SELECT 1 FROM public.ops_work_people p WHERE p.card_id = w.id AND p.role = 'owner' AND p.email = v_who);
  END IF;

  FOR v_key, v_title IN SELECT * FROM (VALUES
      ('new_a_leads', 'New A leads'), ('up_for_grabs', 'Up for grabs'), ('set_outcome', 'Set the outcome'),
      ('grade', 'Grade'), ('calls_due', 'Calls due today'), ('answers_stale', 'Answers gone stale'),
      ('back_from_park', 'Back from park'), ('follow_ups', 'Follow-ups'), ('build_setup', 'Build or check setup'),
      ('live_not_selling', 'Live not selling, at risk'), ('work_cards_due', 'Work cards due')) s(k, t) LOOP
    SELECT COALESCE(jsonb_agg(i.item ORDER BY i.due NULLS LAST, i.item->>'arrived_at', i.item->>'name'), '[]'::jsonb) INTO v_items
      FROM (SELECT * FROM pg_temp.w4847_items i WHERE i.section = v_key AND (i.section = 'up_for_grabs' OR i.mine)
             ORDER BY i.due NULLS LAST, i.item->>'arrived_at', i.item->>'name' LIMIT 100) i;
    v_sections := v_sections || jsonb_build_array(jsonb_build_object(
      'key', v_key, 'title', v_title,
      'count', (SELECT count(*) FROM pg_temp.w4847_items i WHERE i.section = v_key AND (i.section = 'up_for_grabs' OR i.mine)),
      'items', v_items));
  END LOOP;

  SELECT count(*) INTO v_badge FROM pg_temp.w4847_items i
   WHERE i.mine AND i.section <> 'up_for_grabs' AND i.due IS NOT NULL AND (i.due AT TIME ZONE v_zone)::date <= v_today;
  RETURN jsonb_build_object('today', v_today, 'time_zone', v_zone, 'scope', v_scope, 'owner', v_who,
                            'count', LEAST(v_badge, 99), 'count_capped', v_badge > 99, 'sections', v_sections);
END;
$$;
REVOKE ALL ON FUNCTION public.work_next_up(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_next_up(text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. History (S28.3 to S28.5, S33.7)
-- ---------------------------------------------------------------------------
-- p_filter: all | calls_messages | emails | changes | automations.
-- p_pipeline: null for every row, else that pipeline's rows and the shared ones.
-- Pages of p_limit (default 50, at most 100) older than p_before.
CREATE FUNCTION public.crm_history(p_record uuid, p_filter text DEFAULT 'all', p_pipeline text DEFAULT NULL,
                                   p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_records; v_filter text := COALESCE(p_filter, 'all'); v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
        v_before timestamptz := COALESCE(p_before, 'infinity'::timestamptz); v_rows jsonb; v_more boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF v_filter NOT IN ('all','calls_messages','emails','changes','automations') THEN
    RAISE EXCEPTION 'invalid_filter: Show all, calls and messages, emails, changes or automations.' USING ERRCODE = '22023';
  END IF;
  IF p_pipeline IS NOT NULL THEN PERFORM public.crm_4847_check_pipeline(p_pipeline); END IF;

  WITH h AS (
    -- Activity: calls, messages, notes, stage moves, the created row.
    (SELECT a.occurred_at AS at, 'activity:' || a.id AS id, a.kind AS kind,
            CASE WHEN a.kind = 'touch' THEN 'calls_messages'
                 WHEN a.via = 'system' OR a.actor_email IS NULL THEN 'automations'
                 ELSE 'changes' END AS filter,
            CASE WHEN a.pipeline IS NOT NULL THEN a.pipeline WHEN a.kind = 'stage_move' THEN c.pipeline ELSE 'both' END AS pipe,
            jsonb_strip_nulls(jsonb_build_object(
              'what', CASE a.kind
                        WHEN 'created' THEN 'Card made'
                        WHEN 'stage_move' THEN format('%s stage: %s → %s', initcap(COALESCE(a.pipeline, c.pipeline)),
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.from_stage)->>'label',
                                                      public.crm_stage_def(COALESCE(a.pipeline, c.pipeline), a.to_stage)->>'label')
                        WHEN 'touch' THEN CASE WHEN a.call_outcome IS NOT NULL THEN 'Call: ' || replace(a.call_outcome, '_', ' ')
                                               ELSE initcap(a.direction) || ' ' || replace(a.channel, '_', ' ') END
                        ELSE 'Note' END,
              'detail', a.body, 'channel', a.channel, 'direction', a.direction, 'call_outcome', a.call_outcome,
              'duration_seconds', a.duration_seconds,
              'who', CASE WHEN a.actor_email IS NULL OR a.via = 'system' THEN 'Mingla' ELSE public.ops_name(a.actor_email) END,
              'via', a.via)) AS row
       FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at < v_before
      ORDER BY a.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Field edits with who and why (rows that only repeat an activity row are left out).
    (SELECT l.created_at, 'audit:' || l.id, 'change', 'changes',
            COALESCE(l.metadata->>'pipeline', 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', replace(replace(l.action, 'crm.', ''), '_', ' '), 'reason', l.reason,
              'detail', l.metadata - 'via', 'who', public.ops_name(l.admin_email), 'via', l.metadata->>'via'))
       FROM public.admin_audit_log l
      WHERE l.target_type = 'crm_record' AND l.target_id = p_record::text AND l.created_at < v_before
        AND NOT (l.metadata ? 'activity_id')
        AND l.action NOT IN ('crm.stage_move','crm.stage_auto_live','crm.log_add','crm.record_create','crm.pipeline_add',
                             'crm.park','crm.unpark','crm.grade_by_hand','crm.demo_outcome')
      ORDER BY l.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Emails in and out (S28.6; full threads arrive with M8 in P6).
    (SELECT COALESCE(e.sent_at, e.created_at), 'email:' || e.id, 'email', 'emails', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', initcap(e.direction) || ' email: ' || COALESCE(e.subject, '(no subject)'),
              'detail', e.snippet, 'direction', e.direction, 'mailbox', e.mailbox, 'who', public.ops_name(e.logged_by)))
       FROM public.crm_email_log e WHERE e.record_id = p_record AND COALESCE(e.sent_at, e.created_at) < v_before
      ORDER BY COALESCE(e.sent_at, e.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    -- Automation sends from the card's form submissions.
    (SELECT COALESCE(s.sent_at, s.due_at, s.created_at), 'send:' || s.id, 'automation_send', 'automations', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', format('Automation email %s: %s', s.status, f.name),
              'detail', s.skip_reason, 'status', s.status, 'opened_at', s.opened_at, 'clicked_at', s.clicked_at, 'who', 'Mingla'))
       FROM public.form_automation_sends s
       JOIN public.form_automation_runs ru ON ru.id = s.run_id
       JOIN public.form_submissions fs ON fs.id = ru.submission_id
       JOIN public.forms f ON f.id = ru.form_id
      WHERE fs.crm_record_id = p_record AND COALESCE(s.sent_at, s.due_at, s.created_at) < v_before
      ORDER BY COALESCE(s.sent_at, s.due_at, s.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    -- Next up items Mingla raised (who was told) and how they cleared.
    (SELECT al.created_at, 'alert:' || al.id, 'alert', 'automations', al.pipeline,
            jsonb_strip_nulls(jsonb_build_object('what', al.title, 'who', 'Mingla',
              'told', (SELECT jsonb_agg(public.ops_name(t)) FROM jsonb_array_elements_text(al.meta->'told') t),
              'cleared_at', al.cleared_at, 'cleared_by', CASE WHEN al.cleared_by = 'system' THEN 'Mingla' ELSE public.ops_name(al.cleared_by) END,
              'detail', al.clear_reason))
       FROM public.crm_alerts al WHERE al.record_id = p_record AND al.created_at < v_before
      ORDER BY al.created_at DESC LIMIT v_lim + 1)
  ), f AS (
    SELECT * FROM h
     WHERE (v_filter = 'all' OR h.filter = v_filter)
       AND (p_pipeline IS NULL OR h.pipe IN (p_pipeline, 'both'))
     ORDER BY h.at DESC, h.id DESC
     LIMIT v_lim + 1
  )
  SELECT COALESCE(jsonb_agg(f.row || jsonb_build_object('id', f.id, 'at', f.at, 'kind', f.kind, 'filter', f.filter,
                                                        'pipeline', CASE f.pipe WHEN 'both' THEN 'Both' ELSE initcap(f.pipe) END)
                            ORDER BY f.at DESC, f.id DESC) FILTER (WHERE f.rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim
    INTO v_rows, v_more
    FROM (SELECT f.*, row_number() OVER (ORDER BY f.at DESC, f.id DESC) AS rn FROM f) f;
  RETURN jsonb_build_object('record_id', p_record, 'filter', v_filter, 'pipeline', p_pipeline, 'items', v_rows,
                            'next_before', CASE WHEN v_more THEN v_rows->-1->>'at' END);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_history(uuid, text, text, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_history(uuid, text, text, timestamptz, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. Saved views (S18.8): personal by default, shared puts it in everyone's row
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.ops_saved_view_save(p_id uuid, p_name text, p_params jsonb, p_shared boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.ops_saved_views;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO public.ops_saved_views (owner_email, name, params, shared)
      VALUES (v.actor_email, btrim(COALESCE(p_name, '')), COALESCE(p_params, '{}'::jsonb), COALESCE(p_shared, false)) RETURNING * INTO r;
    ELSE
      UPDATE public.ops_saved_views SET name = btrim(COALESCE(p_name, name)), params = COALESCE(p_params, params),
             shared = COALESCE(p_shared, shared), updated_at = now()
       WHERE id = p_id AND owner_email = v.actor_email RETURNING * INTO r;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: That view is not yours, or it is gone.' USING ERRCODE = 'P0002';
      END IF;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'name_taken: You already have a view with that name.' USING ERRCODE = '22023';
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_view: A view needs a name of 1 to 60 characters and its filters.' USING ERRCODE = '22023';
  END;
  RETURN to_jsonb(r);
END;
$$;
CREATE FUNCTION public.ops_saved_views_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object('mine', s.owner_email = v.actor_email, 'owner_name', public.ops_name(s.owner_email))
                                    ORDER BY s.owner_email <> v.actor_email, lower(s.name))
                     FROM public.ops_saved_views s WHERE s.owner_email = v.actor_email OR s.shared), '[]'::jsonb);
END;
$$;
CREATE FUNCTION public.ops_saved_view_delete(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  DELETE FROM public.ops_saved_views WHERE id = p_id AND owner_email = v.actor_email;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That view is not yours, or it is gone.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('id', p_id, 'deleted', true);
END;
$$;
REVOKE ALL ON FUNCTION public.ops_saved_view_save(uuid, text, jsonb, boolean), public.ops_saved_views_list(), public.ops_saved_view_delete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ops_saved_view_save(uuid, text, jsonb, boolean), public.ops_saved_views_list(), public.ops_saved_view_delete(uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. The runner's cron (every 5 minutes; the function itself is gated by
--     ops_settings.outreach_runner.on, which ships false).
-- ---------------------------------------------------------------------------
DO $cron$
DECLARE v_job bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN RETURN; END IF;
  IF to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN
    RAISE NOTICE '#4847: pg_net unavailable; outreach runner not scheduled'; RETURN;
  END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url')
    OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key') THEN
    RAISE NOTICE '#4847: runtime vault rows unavailable; outreach runner not scheduled'; RETURN;
  END IF;
  SELECT jobid INTO v_job FROM cron.job WHERE jobname = 'issue_4847_outreach_runner';
  IF v_job IS NOT NULL THEN PERFORM cron.unschedule(v_job); END IF;
  PERFORM cron.schedule('issue_4847_outreach_runner', '*/5 * * * *', $job$SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/outreach-runner',
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)$job$);
END
$cron$;

-- Self-check: no policy, no client grant on the new tables.
DO $chk$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename IN ('crm_alerts','ops_saved_views','crm_upload_tokens'))
     OR has_table_privilege('authenticated', 'public.crm_alerts', 'SELECT')
     OR has_table_privilege('anon', 'public.crm_upload_tokens', 'SELECT') THEN
    RAISE EXCEPTION '#4847 M10: a new table is open to clients';
  END IF;
END
$chk$;

COMMIT;
