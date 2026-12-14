-- Issue #4847 M5 (P2): lead rotation per country (Spec 3/8 M5; S38, S28.7;
-- Q21, Q22; Seth's approved call 3: A leads skip anyone off shift, and when
-- nobody is available the lead goes to Up for grabs with the whole list told;
-- Seth 10 Dec Q4: a card with no city goes to Up for grabs).
--
--   1. crm_lead_rotation (one list per country, NG and US), its history
--      crm_lead_rotation_events (who, what, when, why) and
--      outreach_person_settings (working hours; WhatsApp calls on or off).
--      RLS on, no policies, service_role only.
--   2. crm_rotation_next(country, is_a_lead): the next person on the country's
--      list. Skips paused people and anyone no longer on the team; for an A
--      lead also anyone off shift (their own zone, days and hours; no settings
--      row = Africa/Lagos, Monday to Friday, 09:00 to 19:00). The person who
--      waited longest goes first (position breaks ties), so the list goes
--      round. The chosen row is taken FOR UPDATE SKIP LOCKED and stamped, so
--      two leads arriving together go to two different people. Null when
--      nobody is available or the country is not NG or US (Up for grabs).
--   3. RPCs (people only, always with a reason, logged): crm_rotation_add,
--      crm_rotation_remove, crm_rotation_pause, crm_rotation_unpause,
--      crm_rotation_move; the reader crm_rotation_get; outreach_person_settings_set.
--   4. No seed of people (no hard-coded owner): Seth fills the lists in Work ›
--      Settings. Forms keep their own owner setting; pointing a form's round
--      robin at this list (and retiring form_owner_rotation) is the forms
--      qualifier's work in P5 of #4847.
--
-- INVARIANTS (declared here, enforced by
-- supabase/migrations/__tests__/issue_4847_p2_grading_rotation.implementor.pg17.test.sql):
-- MINGLA-INVARIANT: I-ROTATION-NO-DOUBLE-ASSIGN | issue #4847 | crm_rotation_next takes the chosen row FOR UPDATE SKIP LOCKED
-- MINGLA-INVARIANT: I-ROTATION-NO-SEEDED-PEOPLE | issue #4847 | this migration inserts no row into crm_lead_rotation
--
-- Probe (read-only):
--   Before: select count(*) from form_owner_rotation;  -- the baseline
--   After:  select country_code, count(*) from crm_lead_rotation group by 1;  -- 0 rows
--
-- ROLLBACK (manual): drop the functions added here; DROP TABLE
-- crm_lead_rotation_events, crm_lead_rotation, outreach_person_settings.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.crm_lead_rotation (
  country_code     text NOT NULL CHECK (country_code IN ('NG','US')),
  person_email     text NOT NULL CHECK (person_email = lower(btrim(person_email)) AND person_email LIKE '%_@_%'),
  position         integer NOT NULL CHECK (position >= 0),   -- 0 only for a moment inside crm_rotation_move
  paused_until     date,
  pause_reason     text CHECK (pause_reason IS NULL OR char_length(pause_reason) BETWEEN 1 AND 300),
  last_assigned_at timestamptz,
  added_by         text NOT NULL,
  added_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country_code, person_email),
  CHECK ((paused_until IS NULL) = (pause_reason IS NULL))
);
CREATE TABLE public.crm_lead_rotation_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  country_code text NOT NULL,
  person_email text NOT NULL,
  action       text NOT NULL CHECK (action IN ('add','remove','pause','unpause','move')),
  detail       jsonb,
  actor_email  text NOT NULL,
  reason       text NOT NULL,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_lead_rotation_events_by_country ON public.crm_lead_rotation_events (country_code, at DESC);
CREATE TABLE public.outreach_person_settings (   -- working hours and WhatsApp calls on or off (S38.8, S40.9)
  email             text PRIMARY KEY CHECK (email = lower(btrim(email))),
  time_zone         text NOT NULL DEFAULT 'Africa/Lagos',
  work_days         smallint[] NOT NULL DEFAULT '{1,2,3,4,5}',   -- ISO days, 1 = Monday
  work_start        time NOT NULL DEFAULT '09:00',
  work_end          time NOT NULL DEFAULT '19:00',
  whatsapp_calls_on boolean NOT NULL DEFAULT false,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        text,
  CHECK (work_start < work_end),
  CHECK (work_days <@ '{1,2,3,4,5,6,7}'::smallint[] AND cardinality(work_days) >= 1)
);

ALTER TABLE public.crm_lead_rotation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_lead_rotation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outreach_person_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_lead_rotation, public.crm_lead_rotation_events, public.outreach_person_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_lead_rotation, public.crm_lead_rotation_events, public.outreach_person_settings TO service_role;

-- ---------------------------------------------------------------------------
-- Shift and the next person
-- ---------------------------------------------------------------------------
-- True when p_at falls in the person's working days and hours (their zone).
CREATE FUNCTION public.outreach_4847_on_shift(p_email text, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE s public.outreach_person_settings; v_local timestamp;
BEGIN
  SELECT * INTO s FROM public.outreach_person_settings x WHERE x.email = p_email;
  IF NOT FOUND THEN
    s.time_zone := 'Africa/Lagos'; s.work_days := '{1,2,3,4,5}'; s.work_start := '09:00'; s.work_end := '19:00';
  END IF;
  BEGIN
    v_local := p_at AT TIME ZONE s.time_zone;
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN false;   -- an unknown zone is never on shift (fails closed)
  END;
  RETURN extract(isodow FROM v_local)::smallint = ANY (s.work_days)
     AND v_local::time >= s.work_start AND v_local::time < s.work_end;
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_4847_on_shift(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_4847_on_shift(text, timestamptz) TO service_role;

-- #4847 gate for INVARIANT rotation-no-double-assign.
CREATE FUNCTION public.crm_rotation_next(p_country text, p_is_a_lead boolean, p_at timestamptz DEFAULT NULL) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_pick text; v_at timestamptz := COALESCE(p_at, clock_timestamp()); v_today date;
BEGIN
  IF p_country IS NULL OR p_country NOT IN ('NG','US') THEN RETURN NULL; END IF;   -- no city: Up for grabs (Q4)
  v_today := (v_at AT TIME ZONE CASE p_country WHEN 'NG' THEN 'Africa/Lagos' ELSE 'America/New_York' END)::date;
  SELECT r.person_email INTO v_pick
    FROM public.crm_lead_rotation r
   WHERE r.country_code = p_country
     AND (r.paused_until IS NULL OR r.paused_until < v_today)
     AND EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = r.person_email)
     AND (NOT COALESCE(p_is_a_lead, false) OR public.outreach_4847_on_shift(r.person_email, v_at))
   ORDER BY r.last_assigned_at NULLS FIRST, r.position, r.person_email
   LIMIT 1
   FOR UPDATE OF r SKIP LOCKED;
  IF v_pick IS NULL THEN RETURN NULL; END IF;
  UPDATE public.crm_lead_rotation SET last_assigned_at = clock_timestamp() WHERE country_code = p_country AND person_email = v_pick;
  RETURN v_pick;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_rotation_next(text, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_rotation_next(text, boolean, timestamptz) TO service_role;

-- Everyone on a list (or on every list when the country is unknown), for
-- "nobody available: everyone on the list is told".
CREATE FUNCTION public.crm_4847_rotation_everyone(p_country text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(DISTINCT r.person_email ORDER BY r.person_email), ARRAY[]::text[])
    FROM public.crm_lead_rotation r
   WHERE (p_country IS NULL OR p_country NOT IN ('NG','US') OR r.country_code = p_country)
     AND EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = r.person_email)
$$;
REVOKE ALL ON FUNCTION public.crm_4847_rotation_everyone(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_rotation_everyone(text) TO service_role;

-- ---------------------------------------------------------------------------
-- Edits (people only, with a reason)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_rotation_country(p_country text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_country IS NULL OR upper(btrim(p_country)) NOT IN ('NG','US') THEN
    RAISE EXCEPTION 'invalid_country: Lead rotation lists are for Nigeria (NG) and the United States (US).' USING ERRCODE = '22023';
  END IF;
  RETURN upper(btrim(p_country));
END;
$$;
GRANT EXECUTE ON FUNCTION public.crm_4847_rotation_country(text) TO service_role;

CREATE FUNCTION public.crm_4847_rotation_log(p_country text, p_email text, p_action text, p_detail jsonb, p_actor text, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.crm_lead_rotation_events (country_code, person_email, action, detail, actor_email, reason)
  VALUES (p_country, p_email, p_action, p_detail, p_actor, p_reason);
  PERFORM public.crm_4847_audit(p_actor, 'crm.rotation_' || p_action, 'crm_lead_rotation', p_country || ':' || p_email, p_detail, p_reason);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_rotation_log(text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_rotation_log(text, text, text, jsonb, text, text) TO service_role;

-- S38.6: anyone on the team, added at the end.
CREATE FUNCTION public.crm_rotation_add(p_country text, p_email text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_c text := public.crm_4847_rotation_country(p_country); v_e text := lower(btrim(COALESCE(p_email, ''))); v_pos integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_e) THEN
    RAISE EXCEPTION 'not_on_team: Only people on the Mingla team can be in a lead rotation.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_lead_rotation:' || v_c, 0));
  IF EXISTS (SELECT 1 FROM public.crm_lead_rotation r WHERE r.country_code = v_c AND r.person_email = v_e) THEN
    RAISE EXCEPTION 'already_in_rotation: They are on this list already.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(max(r.position), 0) + 1 INTO v_pos FROM public.crm_lead_rotation r WHERE r.country_code = v_c;
  INSERT INTO public.crm_lead_rotation (country_code, person_email, position, added_by) VALUES (v_c, v_e, v_pos, v.actor_email);
  PERFORM public.crm_4847_rotation_log(v_c, v_e, 'add', jsonb_build_object('position', v_pos), v.actor_email, v_reason);
  RETURN public.crm_4847_rotation_json(v_c);
END;
$$;

-- S38.5: leads they already own stay with them.
CREATE FUNCTION public.crm_rotation_remove(p_country text, p_email text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_c text := public.crm_4847_rotation_country(p_country); v_e text := lower(btrim(COALESCE(p_email, ''))); v_pos integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_lead_rotation:' || v_c, 0));
  DELETE FROM public.crm_lead_rotation r WHERE r.country_code = v_c AND r.person_email = v_e RETURNING r.position INTO v_pos;
  IF v_pos IS NULL THEN
    RAISE EXCEPTION 'not_in_rotation: They are not on this list.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.crm_lead_rotation SET position = position - 1 WHERE country_code = v_c AND position > v_pos;
  PERFORM public.crm_4847_rotation_log(v_c, v_e, 'remove', jsonb_build_object('position', v_pos), v.actor_email, v_reason);
  RETURN public.crm_4847_rotation_json(v_c);
END;
$$;

-- S38.4: paused until a date (inclusive), or with no date until unpaused.
CREATE FUNCTION public.crm_rotation_pause(p_country text, p_email text, p_until date DEFAULT NULL, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_c text := public.crm_4847_rotation_country(p_country); v_e text := lower(btrim(COALESCE(p_email, ''))); v_until date;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_until IS NOT NULL AND p_until < public.ops_today(NULL) THEN
    RAISE EXCEPTION 'invalid_until: Pause until today or a later date.' USING ERRCODE = '22023';
  END IF;
  v_until := COALESCE(p_until, 'infinity'::date);
  UPDATE public.crm_lead_rotation SET paused_until = v_until, pause_reason = v_reason
   WHERE country_code = v_c AND person_email = v_e;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_in_rotation: They are not on this list.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.crm_4847_rotation_log(v_c, v_e, 'pause', jsonb_build_object('until', CASE WHEN p_until IS NULL THEN 'unpaused' ELSE p_until::text END), v.actor_email, v_reason);
  RETURN public.crm_4847_rotation_json(v_c);
END;
$$;

CREATE FUNCTION public.crm_rotation_unpause(p_country text, p_email text, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_c text := public.crm_4847_rotation_country(p_country); v_e text := lower(btrim(COALESCE(p_email, '')));
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  UPDATE public.crm_lead_rotation SET paused_until = NULL, pause_reason = NULL
   WHERE country_code = v_c AND person_email = v_e AND paused_until IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_paused: They are not paused on this list.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.crm_4847_rotation_log(v_c, v_e, 'unpause', NULL, v.actor_email, v_reason);
  RETURN public.crm_4847_rotation_json(v_c);
END;
$$;

-- S38.7: move to a position (1 = first).
CREATE FUNCTION public.crm_rotation_move(p_country text, p_email text, p_position integer, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_reason text; v_c text := public.crm_4847_rotation_country(p_country); v_e text := lower(btrim(COALESCE(p_email, '')));
        v_old integer; v_max integer; v_new integer;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_reason := public.crm_4847_reason(p_reason);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm_lead_rotation:' || v_c, 0));
  SELECT r.position INTO v_old FROM public.crm_lead_rotation r WHERE r.country_code = v_c AND r.person_email = v_e;
  IF v_old IS NULL THEN
    RAISE EXCEPTION 'not_in_rotation: They are not on this list.' USING ERRCODE = '22023';
  END IF;
  SELECT max(r.position) INTO v_max FROM public.crm_lead_rotation r WHERE r.country_code = v_c;
  v_new := LEAST(GREATEST(COALESCE(p_position, v_old), 1), v_max);
  IF v_new = v_old THEN RETURN public.crm_4847_rotation_json(v_c); END IF;
  UPDATE public.crm_lead_rotation SET position = 0 WHERE country_code = v_c AND person_email = v_e;
  IF v_new < v_old THEN
    UPDATE public.crm_lead_rotation SET position = position + 1 WHERE country_code = v_c AND position >= v_new AND position < v_old;
  ELSE
    UPDATE public.crm_lead_rotation SET position = position - 1 WHERE country_code = v_c AND position > v_old AND position <= v_new;
  END IF;
  UPDATE public.crm_lead_rotation SET position = v_new WHERE country_code = v_c AND person_email = v_e;
  PERFORM public.crm_4847_rotation_log(v_c, v_e, 'move', jsonb_build_object('from', v_old, 'to', v_new), v.actor_email, v_reason);
  RETURN public.crm_4847_rotation_json(v_c);
END;
$$;

-- S38.3: order, status, leads this week, and ▶ on whoever gets the next lead.
CREATE FUNCTION public.crm_4847_rotation_json(p_country text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH l AS (
    SELECT r.*, EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = r.person_email) AS on_team,
           (r.paused_until IS NOT NULL AND r.paused_until >= public.ops_today(NULL)) AS paused
      FROM public.crm_lead_rotation r WHERE r.country_code = p_country),
  nxt AS (SELECT l.person_email FROM l WHERE NOT l.paused AND l.on_team ORDER BY l.last_assigned_at NULLS FIRST, l.position, l.person_email LIMIT 1)
  SELECT jsonb_build_object(
    'country', p_country,
    'people', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'email', l.person_email, 'name', public.ops_name(l.person_email), 'position', l.position,
        'status', CASE WHEN NOT l.on_team THEN 'not_on_team' WHEN l.paused THEN 'paused' ELSE 'in_rotation' END,
        'paused_until', CASE WHEN l.paused_until = 'infinity'::date THEN NULL ELSE l.paused_until END,
        'paused_until_unpaused', l.paused_until = 'infinity'::date, 'pause_reason', l.pause_reason,
        'last_assigned_at', l.last_assigned_at,
        'leads_this_week', (SELECT count(*) FROM public.crm_record_owners o
                             WHERE o.owner_email = l.person_email AND o.added_by = 'rotation'
                               AND o.added_at >= date_trunc('week', now())),
        'next', l.person_email = (SELECT person_email FROM nxt)) ORDER BY l.position) FROM l), '[]'::jsonb),
    'changes', COALESCE((SELECT jsonb_agg(jsonb_build_object('email', e.person_email, 'action', e.action, 'detail', e.detail,
                                                             'by', e.actor_email, 'reason', e.reason, 'at', e.at) ORDER BY e.at DESC)
                           FROM (SELECT * FROM public.crm_lead_rotation_events x WHERE x.country_code = p_country ORDER BY x.at DESC LIMIT 50) e), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_rotation_json(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_rotation_json(text) TO service_role;

CREATE FUNCTION public.crm_rotation_get(p_country text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN public.crm_4847_rotation_json(public.crm_4847_rotation_country(p_country));
END;
$$;

-- S38.8, S40.9: working hours. Your own need no reason; someone else's do.
CREATE FUNCTION public.outreach_person_settings_set(p_email text DEFAULT NULL, p_time_zone text DEFAULT NULL, p_work_days smallint[] DEFAULT NULL,
                                                   p_work_start time DEFAULT NULL, p_work_end time DEFAULT NULL,
                                                   p_whatsapp_calls_on boolean DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_e text; v_reason text; s public.outreach_person_settings;
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  v_e := lower(btrim(COALESCE(p_email, v.actor_email)));
  IF v_e <> v.actor_email THEN
    v_reason := public.crm_4847_reason(p_reason);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d WHERE d.email = v_e) THEN
    RAISE EXCEPTION 'not_on_team: Working hours are for people on the Mingla team.' USING ERRCODE = '22023';
  END IF;
  IF p_time_zone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = p_time_zone) THEN
    RAISE EXCEPTION 'invalid_zone: Pick a time zone from the list.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    INSERT INTO public.outreach_person_settings AS o (email, time_zone, work_days, work_start, work_end, whatsapp_calls_on, updated_at, updated_by)
    VALUES (v_e, COALESCE(p_time_zone, 'Africa/Lagos'), COALESCE(p_work_days, '{1,2,3,4,5}'), COALESCE(p_work_start, '09:00'),
            COALESCE(p_work_end, '19:00'), COALESCE(p_whatsapp_calls_on, false), clock_timestamp(), v.actor_email)
    ON CONFLICT (email) DO UPDATE SET
      time_zone = COALESCE(p_time_zone, o.time_zone), work_days = COALESCE(p_work_days, o.work_days),
      work_start = COALESCE(p_work_start, o.work_start), work_end = COALESCE(p_work_end, o.work_end),
      whatsapp_calls_on = COALESCE(p_whatsapp_calls_on, o.whatsapp_calls_on), updated_at = clock_timestamp(), updated_by = v.actor_email
    RETURNING * INTO s;
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'invalid_hours: Working hours start before they end, on at least one day of the week.' USING ERRCODE = '22023';
  END;
  PERFORM public.crm_4847_audit(v.actor_email, 'crm.person_settings', 'outreach_person', v_e, to_jsonb(s) - 'updated_at', v_reason);
  RETURN to_jsonb(s);
END;
$$;

REVOKE ALL ON FUNCTION public.crm_rotation_add(text, text, text), public.crm_rotation_remove(text, text, text),
  public.crm_rotation_pause(text, text, date, text), public.crm_rotation_unpause(text, text, text),
  public.crm_rotation_move(text, text, integer, text), public.crm_rotation_get(text),
  public.outreach_person_settings_set(text, text, smallint[], time, time, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_rotation_add(text, text, text), public.crm_rotation_remove(text, text, text),
  public.crm_rotation_pause(text, text, date, text), public.crm_rotation_unpause(text, text, text),
  public.crm_rotation_move(text, text, integer, text), public.crm_rotation_get(text),
  public.outreach_person_settings_set(text, text, smallint[], time, time, boolean, text) TO authenticated, service_role;

COMMIT;
