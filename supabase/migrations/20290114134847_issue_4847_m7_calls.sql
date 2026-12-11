-- #4847 M7 (P6): calls log themselves, recordings stay with Mingla, transcripts and summaries (S29, S40, S4; Q22).
--
--   1. crm_calls (one row per PressOne or WhatsApp call, idempotent on provider + call id),
--      crm_call_transcripts (kept apart so lists never load text), provider_webhook_events
--      (raw capture for PressOne, Meta and Gmail; a refused delivery keeps no payload).
--   2. Private bucket call-recordings with NO storage policy (invariant recordings-private):
--      objects are only reached through crm_call_recording_access, which checks the viewer is an
--      admin or an owner of the card, and a 5-minute signed URL minted by call-recording-fetch.
--   3. crm_activity gains call_id; a call outcome may now sit on an inbound call and on a
--      WhatsApp call (S40.5). A call writes ONE touch with message_ref 'call:<id>'.
--   4. Setting an outcome later (from the call summary) fires the same rules as logging it.
--   5. Service-role RPCs for the edge functions (E1 to E4) and team RPCs for Admin (history,
--      Needs linking, Play, Read transcript, Undo).
--   6. ops_settings keys pressone (mode capture), call_ai, storage (no ceiling: nothing is stored
--      until Seth sets it), whatsapp and gmail. All integrations ship off.
--
-- Probe M7:
--   before: select count(*) from storage.buckets where id='call-recordings';   -- 0
--   after:  the same returns 1 (public=false on the real project);
--           select count(*) from pg_policies where tablename='objects' and qual ilike '%call-recordings%';  -- 0
-- Rollback: DROP the functions and triggers added here; DROP TABLE crm_call_transcripts, crm_calls,
--   provider_webhook_events; ALTER TABLE crm_activity DROP COLUMN call_id and restore the two checks;
--   DELETE FROM storage.buckets WHERE id='call-recordings' (only while it is empty).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Settings keys (copied from 20290114074847_issue_4847_m10_alerts_next_up_history.sql; +5 keys)
-- ---------------------------------------------------------------------------
ALTER TABLE public.ops_settings DROP CONSTRAINT ops_settings_key_check,
  ADD CONSTRAINT ops_settings_key_check CHECK (key = ANY (ARRAY['auto_steps','brand_auto_cards','brand_auto_since','marketing_owner',
    'follow_through_since','auto_promo_cards','tap_to_pay_release','auto_card_routes','native_connect_onboarding','cadence_sweep',
    'outreach_runner','pressone','call_ai','storage','whatsapp','gmail']));
INSERT INTO public.ops_settings (key, value, updated_by) VALUES
  ('pressone', '{"mode":"capture","account_id":null,"extensions":{},"backfill_cursor":null,"backfill_days":90,"daily_budget":300}', 'system'),
  ('call_ai', '{"transcribe_model":"gemini-3.5-transcribe","summary_model":"gemini-3.8-flash","apply_threshold":0.8,"on":false}', 'system'),
  ('storage', '{"recording_ceiling_bytes":null}', 'system'),
  ('whatsapp', '{"inbox_live":false,"calls_live":false,"verify_token":null,"phone_number_id":null,"waba_id":null,"disconnected_at":null,"disconnected_reason":null}', 'system'),
  ('gmail', '{"topic":null,"push_audience":null,"push_service_account":null,"internal_domains":["usemingla.com"]}', 'system')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('pressone','whatsapp')),
  provider_call_id text NOT NULL CHECK (char_length(provider_call_id) BETWEEN 1 AND 200),
  record_id uuid REFERENCES public.crm_records(id) ON DELETE SET NULL,     -- null = Needs linking (S29.8)
  pipeline text CHECK (pipeline IS NULL OR pipeline IN ('hosts','creators')),
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  counterpart_e164 text CHECK (counterpart_e164 IS NULL OR counterpart_e164 ~ '^\+[0-9]{6,16}$'),
  team_email text, extension text,
  started_at timestamptz NOT NULL, answered boolean NOT NULL,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 14400),
  recording_status text NOT NULL DEFAULT 'none' CHECK (recording_status IN ('none','pending','stored','failed','expired')),
  recording_ref text,                    -- the provider's recording id
  recording_path text CHECK (recording_path IS NULL OR recording_path ~ '^[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.mp3$'),
  recording_bytes bigint, recording_tries integer NOT NULL DEFAULT 0, recording_error text,
  ai_status text NOT NULL DEFAULT 'none' CHECK (ai_status IN ('none','queued','done','failed','skipped')),
  ai_error text,
  summary jsonb,                         -- {summary, outcome, confidence, next_contact_at, promises[], answers[], unsure[], cut_off}
  applied jsonb, applied_at timestamptz, undone_at timestamptz, undone_by text,
  needs_human_check boolean NOT NULL DEFAULT false,
  activity_id uuid,
  via text NOT NULL DEFAULT 'webhook' CHECK (via IN ('webhook','backfill')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_call_id));
CREATE INDEX crm_calls_by_record ON public.crm_calls (record_id, started_at DESC);
CREATE INDEX crm_calls_unlinked ON public.crm_calls (started_at DESC) WHERE record_id IS NULL;
CREATE INDEX crm_calls_recording_due ON public.crm_calls (created_at) WHERE recording_status = 'pending';
CREATE INDEX crm_calls_ai_due ON public.crm_calls (created_at) WHERE ai_status = 'queued';

CREATE TABLE public.crm_call_transcripts (
  call_id uuid PRIMARY KEY REFERENCES public.crm_calls(id) ON DELETE CASCADE,
  model text NOT NULL, transcript text NOT NULL CHECK (char_length(transcript) <= 200000),
  created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE public.provider_webhook_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('pressone','whatsapp','gmail')),
  event_type text CHECK (event_type IS NULL OR char_length(event_type) <= 80),
  dedupe_key text CHECK (dedupe_key IS NULL OR char_length(dedupe_key) <= 200),
  received_at timestamptz NOT NULL DEFAULT now(),
  signature_ok boolean NOT NULL,
  payload jsonb CHECK (signature_ok OR payload IS NULL),     -- a refused delivery keeps no payload
  processed_at timestamptz, error text CHECK (error IS NULL OR char_length(error) <= 500),
  UNIQUE (provider, dedupe_key));
CREATE INDEX provider_webhook_events_recent ON public.provider_webhook_events (provider, received_at DESC);

ALTER TABLE public.crm_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_call_transcripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_calls, public.crm_call_transcripts, public.provider_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_calls, public.crm_call_transcripts, public.provider_webhook_events TO service_role;

DO $bucket$
BEGIN
  -- The CI Postgres baseline ships a stripped storage schema (same guard as 20281203584490).
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'public') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('call-recordings', 'call-recordings', false, 50 * 1024 * 1024, ARRAY['audio/mpeg','audio/mp3','audio/wav','audio/ogg'])
    ON CONFLICT (id) DO NOTHING;
  ELSE
    INSERT INTO storage.buckets (id, name) VALUES ('call-recordings', 'call-recordings') ON CONFLICT (id) DO NOTHING;
  END IF;
END
$bucket$;

-- ---------------------------------------------------------------------------
-- 3. crm_activity: call link, outcomes on inbound and WhatsApp calls (S40.5)
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_activity ADD COLUMN call_id uuid REFERENCES public.crm_calls(id) ON DELETE SET NULL;
ALTER TABLE public.crm_activity DROP CONSTRAINT crm_activity_call_outcome_check,
  ADD CONSTRAINT crm_activity_call_outcome_check CHECK (call_outcome IS NULL OR (kind = 'touch' AND channel IN ('phone','whatsapp')
    AND direction IN ('outbound','inbound')
    AND call_outcome IN ('demo_booked','spoke_follow_up','call_back','no_answer','not_interested','wrong_number')));
ALTER TABLE public.crm_activity DROP CONSTRAINT crm_activity_duration_check,
  ADD CONSTRAINT crm_activity_duration_check CHECK (duration_seconds IS NULL OR (kind = 'touch' AND channel IN ('phone','whatsapp')
    AND duration_seconds >= 0 AND duration_seconds <= 14400));
CREATE UNIQUE INDEX crm_activity_one_per_call ON public.crm_activity (call_id) WHERE call_id IS NOT NULL;

-- An outcome set after the call (from its summary) runs the same rules as one logged with it.
CREATE TRIGGER crm_4847_apply_call_outcome_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL)
  EXECUTE FUNCTION public.crm_4847_apply_call_outcome();
CREATE TRIGGER automation_4847_event_from_activity_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL)
  EXECUTE FUNCTION public.automation_4847_event_from_activity();
CREATE TRIGGER automation_4847_on_touch_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL)
  EXECUTE FUNCTION public.automation_4847_on_touch();
CREATE TRIGGER crm_4847_alerts_on_touch_later AFTER UPDATE OF call_outcome ON public.crm_activity
  FOR EACH ROW WHEN (OLD.call_outcome IS NULL AND NEW.call_outcome IS NOT NULL)
  EXECUTE FUNCTION public.crm_4847_alerts_on_touch();

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
-- Every live card whose phone matches the number (all of the card's numbers; full key or last 9).
CREATE FUNCTION public.crm_4847_cards_for_phone(p_e164 text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(DISTINCT i.record_id), ARRAY[]::uuid[])
    FROM public.crm_record_identifiers i
    JOIN public.crm_records r ON r.id = i.record_id AND r.deleted_at IS NULL AND r.archived_at IS NULL AND r.merged_into_id IS NULL
   WHERE i.kind = 'phone' AND p_e164 IS NOT NULL
     AND (i.value_key = public.crm_ident_key('phone', p_e164)
          OR (char_length(public.crm_ident_key('phone', p_e164)) >= 9 AND i.tail9 = right(public.crm_ident_key('phone', p_e164), 9)))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_cards_for_phone(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_cards_for_phone(text) TO service_role;

-- The viewer may hear and read a call: an admin, or an owner of the call's card (S29.2).
CREATE FUNCTION public.crm_4847_can_hear(p_record uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_email text;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  IF public.is_admin_user() THEN RETURN true; END IF;
  IF p_record IS NULL THEN RETURN false; END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  RETURN EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = p_record AND o.owner_email = v_email);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_can_hear(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_can_hear(uuid) TO service_role;

CREATE FUNCTION public.crm_4847_call_row(c public.crm_calls) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'provider', c.provider, 'record_id', c.record_id, 'pipeline', c.pipeline, 'direction', c.direction,
    'number', c.counterpart_e164, 'who', public.ops_name(c.team_email), 'team_email', c.team_email,
    'started_at', c.started_at, 'answered', c.answered, 'duration_seconds', c.duration_seconds,
    'recording', c.recording_status, 'ai', c.ai_status,
    'summary', c.summary->>'summary', 'outcome', c.summary->>'outcome', 'cut_off', (c.summary->>'cut_off')::boolean,
    'promises', c.summary->'promises', 'unsure', c.summary->'unsure',
    'applied', c.applied IS NOT NULL AND c.undone_at IS NULL, 'applied_outcome', c.applied->>'outcome',
    'undone', c.undone_at IS NOT NULL, 'needs_human_check', c.needs_human_check,
    'has_transcript', EXISTS (SELECT 1 FROM public.crm_call_transcripts t WHERE t.call_id = c.id),
    'via', c.via))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_call_row(public.crm_calls) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_call_row(public.crm_calls) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Service-role RPCs (edge functions)
-- ---------------------------------------------------------------------------
-- One webhook delivery. A repeat of the same dedupe key does nothing (returns duplicate=true).
CREATE FUNCTION public.provider_webhook_record(p_provider text, p_event_type text, p_dedupe_key text,
                                               p_signature_ok boolean, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO public.provider_webhook_events (provider, event_type, dedupe_key, signature_ok, payload)
  VALUES (p_provider, left(p_event_type, 80), left(p_dedupe_key, 200), p_signature_ok,
          CASE WHEN p_signature_ok THEN p_payload END)
  ON CONFLICT (provider, dedupe_key) DO NOTHING
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'duplicate', v_id IS NULL);
END;
$$;

CREATE FUNCTION public.provider_webhook_done(p_id bigint, p_error text DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE public.provider_webhook_events SET processed_at = now(), error = left(p_error, 500) WHERE id = p_id
$$;

-- E1 / E4 / E7: one call. Idempotent on provider + call id: a repeat refreshes the call, never a second touch.
-- p_call: {call_id, direction, number, extension, team_email, started_at, answered, duration_seconds, recording_ref}
CREATE FUNCTION public.crm_call_ingest(p_provider text, p_call jsonb, p_via text DEFAULT 'webhook') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ext text := NULLIF(btrim(p_call->>'extension'), '');
  v_team text := lower(NULLIF(btrim(p_call->>'team_email'), ''));
  v_num text := NULLIF(btrim(p_call->>'number'), '');
  v_cards uuid[]; v_record uuid; v_pipe text; c public.crm_calls; v_act uuid; v_new boolean;
  v_answered boolean := COALESCE((p_call->>'answered')::boolean, false);
  v_dir text := p_call->>'direction';
  v_dur integer := NULLIF(p_call->>'duration_seconds', '')::integer;
BEGIN
  IF p_provider NOT IN ('pressone','whatsapp') THEN RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023'; END IF;
  IF NULLIF(btrim(p_call->>'call_id'), '') IS NULL THEN RAISE EXCEPTION 'invalid_call: no call id' USING ERRCODE = '22023'; END IF;
  IF v_dir NOT IN ('inbound','outbound') THEN RAISE EXCEPTION 'invalid_call: direction' USING ERRCODE = '22023'; END IF;
  IF v_num IS NOT NULL AND v_num !~ '^\+[0-9]{6,16}$' THEN v_num := NULL; END IF;
  IF v_team IS NULL AND v_ext IS NOT NULL THEN
    SELECT lower(s.value->'extensions'->>v_ext) INTO v_team FROM public.ops_settings s WHERE s.key = 'pressone';
  END IF;
  v_cards := public.crm_4847_cards_for_phone(v_num);
  IF cardinality(v_cards) = 1 THEN
    v_record := v_cards[1];
    SELECT r.pipeline INTO v_pipe FROM public.crm_records r WHERE r.id = v_record;
  END IF;

  v_new := NOT EXISTS (SELECT 1 FROM public.crm_calls x WHERE x.provider = p_provider AND x.provider_call_id = p_call->>'call_id');
  INSERT INTO public.crm_calls (provider, provider_call_id, record_id, pipeline, direction, counterpart_e164, team_email, extension,
                                started_at, answered, duration_seconds, recording_status, recording_ref, via)
  VALUES (p_provider, p_call->>'call_id', v_record, v_pipe, v_dir, v_num, v_team, v_ext,
          COALESCE((p_call->>'started_at')::timestamptz, now()), v_answered, v_dur,
          CASE WHEN NULLIF(p_call->>'recording_ref', '') IS NOT NULL THEN 'pending' ELSE 'none' END,
          NULLIF(p_call->>'recording_ref', ''), CASE WHEN p_via = 'backfill' THEN 'backfill' ELSE 'webhook' END)
  ON CONFLICT (provider, provider_call_id) DO UPDATE
     SET answered = EXCLUDED.answered OR public.crm_calls.answered,
         duration_seconds = COALESCE(EXCLUDED.duration_seconds, public.crm_calls.duration_seconds),
         recording_ref = COALESCE(public.crm_calls.recording_ref, EXCLUDED.recording_ref),
         recording_status = CASE WHEN public.crm_calls.recording_status = 'none' AND EXCLUDED.recording_ref IS NOT NULL
                                 THEN 'pending' ELSE public.crm_calls.recording_status END,
         team_email = COALESCE(public.crm_calls.team_email, EXCLUDED.team_email),
         updated_at = now()
  RETURNING * INTO c;

  -- One touch per call, on its card (S29.1). Nothing for Needs linking until it is linked.
  IF c.record_id IS NOT NULL AND c.activity_id IS NULL THEN
    v_act := public.crm_4847_call_touch(c);
    UPDATE public.crm_calls SET activity_id = v_act WHERE id = c.id RETURNING * INTO c;
  END IF;
  RETURN jsonb_build_object('call_id', c.id, 'record_id', c.record_id, 'matched', c.record_id IS NOT NULL,
                            'candidates', cardinality(v_cards), 'new', v_new, 'recording', c.recording_status);
END;
$$;

-- The touch for a call: channel phone (PressOne) or whatsapp, the caller as actor, "no answer" on
-- an outbound call nobody picked up (which counts the try, S29.1).
CREATE FUNCTION public.crm_4847_call_touch(c public.crm_calls) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_act uuid; v_known boolean;
BEGIN
  v_known := c.team_email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.admin_users a WHERE lower(a.email) = c.team_email AND a.status = 'active'
    UNION ALL SELECT 1 FROM public.admin_team_members m WHERE lower(m.email) = c.team_email AND m.status = 'active');
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, channel, direction, message_ref, call_outcome,
                                   duration_seconds, occurred_at, pipeline, call_id)
  VALUES (c.record_id, 'touch', CASE WHEN v_known THEN c.team_email END,
          CASE WHEN v_known THEN c.provider ELSE 'system' END,
          CASE WHEN c.answered THEN NULL WHEN c.direction = 'inbound' THEN 'Missed call' ELSE 'No answer' END,
          CASE c.provider WHEN 'whatsapp' THEN 'whatsapp' ELSE 'phone' END, c.direction, 'call:' || c.id,
          CASE WHEN NOT c.answered AND c.direction = 'outbound' THEN 'no_answer' END,
          c.duration_seconds, c.started_at, c.pipeline, c.id)
  RETURNING id INTO v_act;
  RETURN v_act;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_call_touch(public.crm_calls) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_call_touch(public.crm_calls) TO service_role;

-- E1 recording.ready: mark the call's recording due (E2 fetches it).
CREATE FUNCTION public.crm_call_recording_ready(p_provider text, p_call_id text, p_recording_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_calls;
BEGIN
  UPDATE public.crm_calls SET recording_ref = COALESCE(recording_ref, p_recording_ref),
         recording_status = CASE WHEN recording_status IN ('none','failed') THEN 'pending' ELSE recording_status END,
         updated_at = now()
   WHERE provider = p_provider AND provider_call_id = p_call_id RETURNING * INTO c;
  RETURN jsonb_build_object('call_id', c.id, 'found', c.id IS NOT NULL, 'recording', c.recording_status);
END;
$$;

-- E2: what to fetch, and the storage guard. No ceiling set means nothing is stored (spend cap).
CREATE FUNCTION public.crm_calls_recordings_due(p_limit integer DEFAULT 10) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_ceiling bigint; v_used bigint;
BEGIN
  SELECT NULLIF(s.value->>'recording_ceiling_bytes', '')::bigint INTO v_ceiling FROM public.ops_settings s WHERE s.key = 'storage';
  SELECT COALESCE(sum(NULLIF(o.metadata->>'size', '')::bigint), 0) INTO v_used FROM storage.objects o;
  RETURN jsonb_build_object(
    'ceiling_bytes', v_ceiling, 'used_bytes', v_used,
    'may_store', v_ceiling IS NOT NULL AND v_used < v_ceiling,
    'why_not', CASE WHEN v_ceiling IS NULL THEN 'no_ceiling' WHEN v_used >= v_ceiling THEN 'over_ceiling' END,
    'calls', COALESCE((SELECT jsonb_agg(jsonb_build_object('call_id', c.id, 'recording_ref', c.recording_ref,
                                                          'started_at', c.started_at, 'tries', c.recording_tries) ORDER BY c.created_at)
                         FROM (SELECT * FROM public.crm_calls c WHERE c.recording_status = 'pending' AND c.recording_ref IS NOT NULL
                                 AND c.recording_tries < 3 ORDER BY c.created_at LIMIT LEAST(GREATEST(p_limit, 1), 50)) c), '[]'::jsonb));
END;
$$;

-- E2 result. stored: the path and size; failed: counts a try, 3 tries make it failed for good.
CREATE FUNCTION public.crm_call_recording_set(p_call uuid, p_status text, p_path text DEFAULT NULL, p_bytes bigint DEFAULT NULL,
                                              p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_calls;
BEGIN
  IF p_status NOT IN ('stored','failed','retry','expired') THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023'; END IF;
  UPDATE public.crm_calls x SET
         recording_status = CASE p_status WHEN 'stored' THEN 'stored' WHEN 'expired' THEN 'expired'
                                          WHEN 'failed' THEN 'failed'
                                          ELSE CASE WHEN x.recording_tries + 1 >= 3 THEN 'failed' ELSE 'pending' END END,
         recording_path = CASE WHEN p_status = 'stored' THEN p_path ELSE x.recording_path END,
         recording_bytes = CASE WHEN p_status = 'stored' THEN p_bytes ELSE x.recording_bytes END,
         recording_tries = x.recording_tries + CASE WHEN p_status = 'retry' THEN 1 ELSE 0 END,
         recording_error = CASE WHEN p_status = 'stored' THEN NULL ELSE left(p_error, 300) END,
         -- S29.4 cost guard: only answered calls of 10 s or more go to the model.
         ai_status = CASE WHEN p_status = 'stored' AND x.ai_status = 'none'
                          THEN CASE WHEN x.answered AND COALESCE(x.duration_seconds, 0) >= 10 THEN 'queued' ELSE 'skipped' END
                          ELSE x.ai_status END,
         updated_at = now()
   WHERE x.id = p_call RETURNING * INTO c;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('call_id', c.id, 'recording', c.recording_status, 'ai', c.ai_status);
END;
$$;

-- E3: what the model is told (names from the card, the team's names, the six outcomes, the rubric).
CREATE FUNCTION public.crm_call_ai_context(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_calls; r public.crm_records;
BEGIN
  SELECT * INTO c FROM public.crm_calls WHERE id = p_call;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO r FROM public.crm_records WHERE id = c.record_id;
  RETURN jsonb_build_object(
    'call_id', c.id, 'recording_path', c.recording_path, 'record_id', c.record_id, 'ai', c.ai_status,
    'answered', c.answered, 'duration_seconds', c.duration_seconds,
    'business', r.name, 'contact', r.contact,
    'team', COALESCE((SELECT jsonb_agg(DISTINCT public.ops_name(x.email)) FROM (
               SELECT a.email FROM public.admin_users a WHERE a.status = 'active'
               UNION SELECT m.email FROM public.admin_team_members m WHERE m.status = 'active') x), '[]'::jsonb),
    'questions', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', q.key, 'text', COALESCE(q.call_wording, q.form_wording)) ORDER BY q.key)
                             FROM public.grading_questions q WHERE q.retired_at IS NULL), '[]'::jsonb),
    'model', (SELECT s.value FROM public.ops_settings s WHERE s.key = 'call_ai'));
END;
$$;

-- E3 result. The summary is checked by the function before it gets here; this stores it and applies
-- a confident outcome (not one of the confused pair), or asks the caller one Next up question.
CREATE FUNCTION public.crm_call_ai_result(p_call uuid, p_status text, p_model text DEFAULT NULL, p_transcript text DEFAULT NULL,
                                          p_summary jsonb DEFAULT NULL, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c public.crm_calls; v_thr numeric; v_conf numeric; v_out text; v_apply boolean := false; v_ask text;
  v_before jsonb; v_task uuid; v_p jsonb; v_pipe text; v_tasks uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO c FROM public.crm_calls WHERE id = p_call FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_status = 'failed' THEN
    UPDATE public.crm_calls SET ai_status = 'failed', ai_error = left(p_error, 300), updated_at = now() WHERE id = p_call;
    RETURN jsonb_build_object('call_id', p_call, 'ai', 'failed');
  END IF;
  IF p_status <> 'done' OR p_summary IS NULL OR jsonb_typeof(p_summary) <> 'object' THEN
    RAISE EXCEPTION 'invalid_result' USING ERRCODE = '22023';
  END IF;
  IF p_transcript IS NOT NULL THEN
    INSERT INTO public.crm_call_transcripts (call_id, model, transcript) VALUES (p_call, COALESCE(p_model, 'unknown'), p_transcript)
    ON CONFLICT (call_id) DO UPDATE SET model = EXCLUDED.model, transcript = EXCLUDED.transcript, created_at = now();
  END IF;
  SELECT COALESCE(NULLIF(s.value->>'apply_threshold', '')::numeric, 0.8) INTO v_thr FROM public.ops_settings s WHERE s.key = 'call_ai';
  v_thr := COALESCE(v_thr, 0.8);
  v_conf := COALESCE(NULLIF(p_summary->>'confidence', '')::numeric, 0);
  v_out := p_summary->>'outcome';
  IF v_out NOT IN ('demo_booked','spoke_follow_up','call_back','no_answer','not_interested','wrong_number') THEN v_out := NULL; END IF;
  v_pipe := COALESCE(c.pipeline, (SELECT r.pipeline FROM public.crm_records r WHERE r.id = c.record_id));

  IF COALESCE((p_summary->>'cut_off')::boolean, false) THEN
    v_ask := 'The recording was cut off: confirm how the call ended';
  ELSIF v_out IS NULL THEN
    v_ask := 'Set the outcome of this call';
  ELSIF v_out IN ('call_back','spoke_follow_up') THEN
    v_ask := 'Was it "call back" or "spoke, follow up"? Set the outcome';   -- the confused pair (S29.6)
  ELSIF v_conf < v_thr THEN
    v_ask := 'Check the outcome Mingla heard: ' || replace(v_out, '_', ' ');
  ELSE
    v_apply := c.activity_id IS NOT NULL
               AND (SELECT a.call_outcome IS NULL FROM public.crm_activity a WHERE a.id = c.activity_id);
    IF NOT v_apply THEN v_ask := NULL; END IF;   -- already set by a person, or no card yet
  END IF;

  IF v_apply THEN
    -- Keep what Undo puts back.
    SELECT jsonb_build_object('next_action', r.next_action, 'due_on', r.due_on,
             'pipelines', (SELECT jsonb_agg(jsonb_build_object('pipeline', x.pipeline, 'call_tries', x.call_tries,
                                                               'sequences_paused_until', x.sequences_paused_until))
                             FROM public.crm_record_pipelines x WHERE x.record_id = r.id))
      INTO v_before FROM public.crm_records r WHERE r.id = c.record_id;
    UPDATE public.crm_activity SET call_outcome = v_out WHERE id = c.activity_id;
    -- Promises become tasks on the card (S29.7).
    FOR v_p IN SELECT * FROM jsonb_array_elements(COALESCE(p_summary->'promises', '[]'::jsonb)) LOOP
      IF jsonb_typeof(v_p) = 'string' AND char_length(btrim(v_p #>> '{}')) BETWEEN 1 AND 200 AND v_pipe IS NOT NULL THEN
        v_task := public.crm_4847_alert_raise(c.record_id, v_pipe, 'task', btrim(v_p #>> '{}'),
                    NULLIF(p_summary->>'next_contact_at', '')::timestamptz,
                    'call_promise:' || c.id || ':' || md5(v_p #>> '{}'), jsonb_build_object('call_id', c.id, 'verb', 'open'));
        IF v_task IS NOT NULL THEN v_tasks := v_tasks || v_task; END IF;
      END IF;
    END LOOP;
    UPDATE public.crm_calls SET applied = jsonb_build_object('outcome', v_out, 'before', v_before, 'tasks', to_jsonb(v_tasks)),
           applied_at = now() WHERE id = p_call;
  ELSIF v_ask IS NOT NULL AND c.record_id IS NOT NULL AND v_pipe IS NOT NULL THEN
    PERFORM public.crm_4847_alert_raise(c.record_id, v_pipe, 'task', v_ask, now(), 'call_question:' || c.id,
              jsonb_build_object('call_id', c.id, 'verb', 'call_outcome', 'for', c.team_email,
                                 'heard', v_out, 'confidence', v_conf));
  END IF;

  UPDATE public.crm_calls SET ai_status = 'done', ai_error = NULL, summary = p_summary,
         needs_human_check = COALESCE((p_summary->>'cut_off')::boolean, false) OR (v_ask IS NOT NULL),
         updated_at = now()
   WHERE id = p_call RETURNING * INTO c;
  RETURN jsonb_build_object('call_id', c.id, 'ai', c.ai_status, 'applied', v_apply, 'asked', v_ask IS NOT NULL AND NOT v_apply,
                            'outcome', v_out);
END;
$$;

-- E3: calls waiting for their summary (only while call_ai is on).
CREATE FUNCTION public.crm_calls_ai_due(p_limit integer DEFAULT 5) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'on', COALESCE((SELECT (s.value->>'on')::boolean FROM public.ops_settings s WHERE s.key = 'call_ai'), false),
    'calls', COALESCE((SELECT jsonb_agg(c.id ORDER BY c.created_at)
                         FROM (SELECT x.id, x.created_at FROM public.crm_calls x WHERE x.ai_status = 'queued' AND x.recording_status = 'stored'
                                ORDER BY x.created_at LIMIT LEAST(GREATEST(COALESCE(p_limit, 5), 1), 20)) c), '[]'::jsonb))
$$;

-- E1, E4, E7: the channel settings (not credentials). Only these keys, merged.
CREATE FUNCTION public.outreach_setting_patch(p_key text, p_patch jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v jsonb;
BEGIN
  IF p_key NOT IN ('pressone','whatsapp','gmail','call_ai') OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'invalid_setting' USING ERRCODE = '22023';
  END IF;
  UPDATE public.ops_settings SET value = value || p_patch, updated_by = 'system', updated_at = now() WHERE key = p_key RETURNING value INTO v;
  RETURN v;
END;
$$;

-- Admin-only edge actions (the PressOne back-fill button) ask this with the caller's token.
CREATE FUNCTION public.outreach_admin_check() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'forbidden: Only admins can do this.' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object('email', v.actor_email);
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.provider_webhook_record(text,text,text,boolean,jsonb)', 'public.provider_webhook_done(bigint,text)',
                           'public.crm_call_ingest(text,jsonb,text)', 'public.crm_call_recording_ready(text,text,text)',
                           'public.crm_calls_recordings_due(integer)', 'public.crm_call_recording_set(uuid,text,text,bigint,text)',
                           'public.crm_call_ai_context(uuid)', 'public.crm_call_ai_result(uuid,text,text,text,jsonb,text)',
                           'public.crm_calls_ai_due(integer)', 'public.outreach_setting_patch(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$g$;

-- ---------------------------------------------------------------------------
-- 6. Team RPCs (Admin)
-- ---------------------------------------------------------------------------
-- Play: checks the viewer, returns the storage path for call-recording-fetch to sign for 5 minutes.
CREATE FUNCTION public.crm_call_recording_access(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_calls;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_calls WHERE id = p_call;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.crm_4847_can_hear(c.record_id) THEN
    RAISE EXCEPTION 'forbidden: Only admins and this card''s owners can play its calls.' USING ERRCODE = '42501';
  END IF;
  IF c.recording_status <> 'stored' OR c.recording_path IS NULL THEN
    RAISE EXCEPTION 'no_recording: This call has no stored recording.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('bucket', 'call-recordings', 'path', c.recording_path);
END;
$$;

CREATE FUNCTION public.crm_call_transcript(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_calls; t public.crm_call_transcripts;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_calls WHERE id = p_call;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.crm_4847_can_hear(c.record_id) THEN
    RAISE EXCEPTION 'forbidden: Only admins and this card''s owners can read its transcript.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO t FROM public.crm_call_transcripts WHERE call_id = p_call;
  RETURN jsonb_build_object('call', public.crm_4847_call_row(c), 'transcript', t.transcript, 'model', t.model);
END;
$$;

-- "Set from the call · Undo" (S29.6): puts back the next step, tries and pauses, clears the outcome and the promise tasks.
CREATE FUNCTION public.crm_call_undo(p_call uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_calls; b jsonb; p jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_calls WHERE id = p_call FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That call is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF c.applied IS NULL OR c.undone_at IS NOT NULL THEN
    RAISE EXCEPTION 'nothing_to_undo: Nothing was set from this call.' USING ERRCODE = '22023';
  END IF;
  b := c.applied->'before';
  UPDATE public.crm_activity SET call_outcome = NULL WHERE id = c.activity_id;
  UPDATE public.crm_records SET next_action = b->>'next_action', due_on = NULLIF(b->>'due_on', '')::date,
         updated_by = v.actor_email, updated_at = clock_timestamp()
   WHERE id = c.record_id;
  FOR p IN SELECT * FROM jsonb_array_elements(COALESCE(b->'pipelines', '[]'::jsonb)) LOOP
    UPDATE public.crm_record_pipelines SET call_tries = (p->>'call_tries')::smallint,
           sequences_paused_until = NULLIF(p->>'sequences_paused_until', '')::timestamptz
     WHERE record_id = c.record_id AND pipeline = p->>'pipeline';
  END LOOP;
  UPDATE public.crm_alerts SET cleared_at = clock_timestamp(), cleared_by = v.actor_email, clear_reason = 'Undone: set from the call.'
   WHERE id IN (SELECT (t #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(c.applied->'tasks', '[]'::jsonb)) t) AND cleared_at IS NULL;
  UPDATE public.crm_calls SET undone_at = now(), undone_by = v.actor_email, updated_at = now() WHERE id = p_call;
  PERFORM public.crm_4847_alert_raise(c.record_id, COALESCE(c.pipeline, (SELECT r.pipeline FROM public.crm_records r WHERE r.id = c.record_id)),
            'task', 'Set the outcome of this call', now(), 'call_question_undo:' || c.id,
            jsonb_build_object('call_id', c.id, 'verb', 'call_outcome', 'for', v.actor_email));
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.call_undo', 'crm_record', c.record_id::text,
                                jsonb_build_object('call_id', c.id, 'outcome', c.applied->>'outcome'),
                                COALESCE(NULLIF(btrim(p_reason), ''), 'Undo: set from the call'));
  RETURN jsonb_build_object('call_id', c.id, 'undone', true);
END;
$$;

-- Needs linking: calls whose number is on no card (or on more than one).
CREATE FUNCTION public.crm_calls_unlinked(p_limit integer DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object('items', COALESCE((
    SELECT jsonb_agg(public.crm_4847_call_row(c) || jsonb_build_object('candidates', cardinality(public.crm_4847_cards_for_phone(c.counterpart_e164)))
                     ORDER BY c.started_at DESC)
      FROM (SELECT * FROM public.crm_calls c WHERE c.record_id IS NULL ORDER BY c.started_at DESC
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)) c), '[]'::jsonb),
    'count', (SELECT count(*) FROM public.crm_calls c WHERE c.record_id IS NULL));
END;
$$;

-- Link a Needs linking call to a card: the touch is written then, with the call's own time.
CREATE FUNCTION public.crm_call_link(p_call uuid, p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_calls; v_pipe text; v_act uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT r.pipeline INTO v_pipe FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.crm_calls SET record_id = p_record, pipeline = v_pipe, updated_at = now()
   WHERE id = p_call AND record_id IS NULL RETURNING * INTO c;
  IF NOT FOUND THEN RAISE EXCEPTION 'already_linked: That call is already on a card.' USING ERRCODE = '22023'; END IF;
  v_act := public.crm_4847_call_touch(c);
  UPDATE public.crm_calls SET activity_id = v_act WHERE id = c.id;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.call_link', 'crm_record', p_record::text,
                                jsonb_build_object('call_id', c.id), 'Linked a call from Needs linking');
  RETURN jsonb_build_object('call_id', c.id, 'record_id', p_record);
END;
$$;

-- The card's calls with their summaries (History rows read this for Play, Read transcript and Undo).
CREATE FUNCTION public.crm_record_calls(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object('can_hear', public.crm_4847_can_hear(p_record), 'items', COALESCE((
    SELECT jsonb_agg(public.crm_4847_call_row(c) ORDER BY c.started_at DESC)
      FROM public.crm_calls c WHERE c.record_id = p_record), '[]'::jsonb));
END;
$$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.crm_call_recording_access(uuid)', 'public.crm_call_transcript(uuid)', 'public.crm_call_undo(uuid,text)',
                           'public.crm_calls_unlinked(integer)', 'public.crm_call_link(uuid,uuid)', 'public.crm_record_calls(uuid)',
                           'public.outreach_admin_check()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
