-- #4959: Admin email audiences. Plays and saved audiences shared by the team, exact lists from a paste or a CSV,
-- and the database side of who an audience reaches.
--
--   admin_play_groups              the play groups (Explorers, Hosts, No Mingla account yet; admins add more).
--   admin_audiences                plays (kind 'play', in a group) and saved audiences (kind 'audience'): a
--                                  definition (lists, exclude lists, up to 5 rules), an optional goal, a revision.
--                                  Archived, never deleted. The ten Activation plays are seeded as built-in rows.
--   admin_audience_revisions       every change to an audience (append-only history; restore makes a new one).
--   admin_audience_lists           exact lists from a paste or a CSV, frozen when built; Rebuild re-matches the
--   admin_audience_list_members    same rows as a new revision. Unmatched and invalid rows are kept, never sent.
--   admin_email_log                + audience_id, audience_revision, list_revisions, from_key, reply_to.
--   admin_email_recipient_deliveries  status may be 'skipped_goal' (reached the goal before their batch).
--   issue_4419_admin_email_delivery_summary  + skipped_goal.
--
-- Who may do what (spec 5.2): any active teammate reads audiences, groups, lists and history; full admins
-- (is_admin_user) create, edit, archive, restore, build and rebuild; only the service role (admin-send-email,
-- after its own teammate check) resolves an audience to people or counts it.
--
-- An audience filter is a People filter (admin_people_filter_check, unchanged) plus five audience-only keys:
-- signed_up, stopped_at, upcoming_ticket, language, beta. The People functions are not replaced.
--
-- Invariants (declared beside their tests):
--   I-4959-LIST-NEVER-WIDENS   admin_audience_resolve returns People rows only (never an unmatched list row);
--                              the edge snapshot then applies consent, opt-out and staff/test rules.
--   I-4959-AUDIENCE-HISTORY    every audience change writes a revision row and an admin_audit_log row; there is
--                              no delete path.
--   Tests: __tests__/issue_4959_email_audiences.implementor.pg17.test.sql,
--          functions/admin-send-email/issue_4959_email_audiences.implementor.test.ts.
--
-- Probe:
--   before: select to_regclass('public.admin_audiences');                                   -- null
--           select count(*) from public.admin_email_recipient_deliveries;                    -- small (no NOT VALID needed)
--   after:  select count(*) from public.admin_audiences where built_in;                      -- 10
--           select count(*) from public.admin_play_groups;                                   -- 3
-- Rollback (in this order):
--   UPDATE public.admin_email_recipient_deliveries SET status = 'skipped_opt_out' WHERE status = 'skipped_goal';
--   ALTER TABLE public.admin_email_recipient_deliveries DROP CONSTRAINT admin_email_recipient_deliveries_status_check,
--     ADD CONSTRAINT admin_email_recipient_deliveries_status_check CHECK (status IN ('pending', 'sending', 'retrying',
--     'accepted', 'failed', 'skipped_opt_out'));
--   re-run issue_4419_admin_email_delivery_summary from 20280703004419 (without skipped_goal);
--   DROP FUNCTION every admin_audience_* / admin_play_group_save function created below;
--   ALTER TABLE public.admin_email_log DROP COLUMN audience_id, DROP COLUMN audience_revision,
--     DROP COLUMN list_revisions, DROP COLUMN from_key, DROP COLUMN reply_to, DROP COLUMN goal_reached_count;
--   DROP TABLE admin_audience_list_members, admin_audience_lists, admin_audience_revisions, admin_audiences,
--     admin_play_groups.

BEGIN;
SET LOCAL lock_timeout = '10s';

--------------------------------------------------------------------------------
-- 1. Tables.
--------------------------------------------------------------------------------
CREATE TABLE public.admin_play_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  position integer NOT NULL DEFAULT 100,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX admin_play_groups_name_key_ci ON public.admin_play_groups (lower(btrim(name)));

CREATE TABLE public.admin_audiences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('play', 'audience')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  group_id uuid NULL REFERENCES public.admin_play_groups(id),
  definition jsonb NOT NULL,
  goal jsonb NULL,
  goal_label text NULL CHECK (char_length(goal_label) <= 60),
  message text NOT NULL DEFAULT '' CHECK (char_length(message) <= 500),
  built_in boolean NOT NULL DEFAULT false,
  archived_at timestamptz NULL,
  archived_by text NULL,
  revision integer NOT NULL DEFAULT 1,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_audiences_play_has_group CHECK (kind <> 'play' OR group_id IS NOT NULL));
CREATE UNIQUE INDEX admin_audiences_live_name_key ON public.admin_audiences (lower(btrim(name))) WHERE archived_at IS NULL;

CREATE TABLE public.admin_audience_revisions (
  audience_id uuid NOT NULL REFERENCES public.admin_audiences(id),
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('create', 'edit', 'archive', 'unarchive', 'restore', 'seed', 'migrate')),
  snapshot jsonb NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  restored_from integer NULL,
  PRIMARY KEY (audience_id, revision));

CREATE TABLE public.admin_audience_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  source text NOT NULL CHECK (source IN ('paste', 'csv')),
  file_name text NULL CHECK (char_length(file_name) <= 200),
  revision integer NOT NULL DEFAULT 1,
  built_at timestamptz NOT NULL DEFAULT now(),
  built_by text NOT NULL,
  rows_total integer NOT NULL DEFAULT 0,
  matched integer NOT NULL DEFAULT 0,
  not_found integer NOT NULL DEFAULT 0,
  invalid integer NOT NULL DEFAULT 0,
  duplicate integer NOT NULL DEFAULT 0,
  archived_at timestamptz NULL,
  archived_by text NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX admin_audience_lists_live_name_key ON public.admin_audience_lists (lower(btrim(name))) WHERE archived_at IS NULL;

CREATE TABLE public.admin_audience_list_members (
  list_id uuid NOT NULL REFERENCES public.admin_audience_lists(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  row_no integer NOT NULL,
  input_email text NULL CHECK (char_length(input_email) <= 320),
  input_phone text NULL CHECK (char_length(input_phone) <= 32),
  input_first_name text NULL CHECK (char_length(input_first_name) <= 80),
  status text NOT NULL CHECK (status IN ('matched', 'not_found', 'invalid', 'duplicate')),
  person_key text NULL,
  matched_email text NULL,
  PRIMARY KEY (list_id, revision, row_no));
CREATE INDEX admin_audience_list_members_status_idx ON public.admin_audience_list_members (list_id, revision, status);
CREATE INDEX admin_audience_list_members_person_idx ON public.admin_audience_list_members (person_key);

ALTER TABLE public.admin_play_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audiences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audience_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audience_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audience_list_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_play_groups, public.admin_audiences, public.admin_audience_revisions,
  public.admin_audience_lists, public.admin_audience_list_members FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_play_groups, public.admin_audiences, public.admin_audience_revisions,
  public.admin_audience_lists, public.admin_audience_list_members TO service_role;

COMMENT ON TABLE public.admin_audiences IS
  '#4959: Admin email plays and saved audiences, shared by the team. Archived, never deleted; every change is in admin_audience_revisions and admin_audit_log.';
COMMENT ON TABLE public.admin_audience_lists IS
  '#4959: exact lists of people from a paste or a CSV. Frozen per revision; unmatched and invalid rows are kept and never sent.';

ALTER TABLE public.admin_email_log
  ADD COLUMN audience_id uuid NULL,
  ADD COLUMN audience_revision integer NULL,
  ADD COLUMN list_revisions jsonb NULL,
  ADD COLUMN from_key text NULL,
  ADD COLUMN reply_to text NULL,
  ADD COLUMN goal_reached_count integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.admin_email_log.goal_reached_count IS
  '#4959: people the audience matched who had already reached its goal when the campaign was created (left out). People who reach it later are skipped at send as delivery status skipped_goal.';
COMMENT ON COLUMN public.admin_email_log.list_revisions IS '#4959: {"<list id>": <revision>} for every list the audience read.';
COMMENT ON COLUMN public.admin_email_log.from_key IS '#4959: the sender option chosen (mingla, creators, locals, hosts, seth, own, shared:<address>).';

ALTER TABLE public.admin_email_recipient_deliveries
  DROP CONSTRAINT admin_email_recipient_deliveries_status_check,
  ADD CONSTRAINT admin_email_recipient_deliveries_status_check
    CHECK (status IN ('pending', 'sending', 'retrying', 'accepted', 'failed', 'skipped_opt_out', 'skipped_goal'));

--------------------------------------------------------------------------------
-- 2. Who is calling.
--------------------------------------------------------------------------------
CREATE FUNCTION public.admin_audience_caller_email() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = auth.uid() $$;
REVOKE ALL ON FUNCTION public.admin_audience_caller_email() FROM PUBLIC, anon, authenticated;

-- A full admin's address, else not_authorized.
CREATE FUNCTION public.admin_audience_admin_actor() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_email text;
BEGIN
  IF NOT COALESCE(public.is_admin_user(), false) THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  v_email := public.admin_audience_caller_email();
  IF v_email IS NULL OR v_email = '' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  RETURN v_email;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_admin_actor() FROM PUBLIC, anon, authenticated;

-- Any active teammate (the same answer the composer gets), or the service role.
CREATE FUNCTION public.admin_audience_assert_teammate() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN RETURN; END IF;
  IF NOT (COALESCE(public.issue_4255_is_active_teammate(), false) OR COALESCE(public.is_admin_user(), false)) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_assert_teammate() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_audience_audit(p_actor text, p_action text, p_target_type text, p_target_id uuid,
                                            p_metadata jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  INSERT INTO public.admin_audit_log (admin_email, action, target_type, target_id, metadata)
  VALUES (p_actor, p_action, p_target_type, p_target_id::text, COALESCE(p_metadata, '{}'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.admin_audience_audit(text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 3. Audience filters and definitions.
--------------------------------------------------------------------------------
-- An audience filter: a People filter plus five audience-only keys.
--   signed_up        yes | no      yes: an account with an app (explorer, host or both)
--   stopped_at       a sign-up step key (^[a-z_]{1,40}$) or none: still signing up and stopped at that step
--   upcoming_ticket  yes | no      holds a live ticket on a paid order for a date still to come
--   language         ^[a-z]{2,3}$  preferred language
--   beta             yes | no      beta tester
CREATE FUNCTION public.admin_audience_filter_check(f jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_val text;
BEGIN
  IF f IS NULL OR jsonb_typeof(f) = 'null' THEN RETURN '{}'::jsonb; END IF;
  IF jsonb_typeof(f) <> 'object' THEN RAISE EXCEPTION 'invalid_filter:shape'; END IF;
  FOR v_key, v_val IN SELECT key, CASE WHEN jsonb_typeof(value) = 'null' THEN NULL ELSE value #>> '{}' END
                        FROM jsonb_each(f)
                       WHERE key IN ('signed_up', 'stopped_at', 'upcoming_ticket', 'language', 'beta') LOOP
    IF v_val IS NULL OR btrim(v_val) IN ('', 'all') THEN CONTINUE; END IF;
    IF v_key IN ('signed_up', 'upcoming_ticket', 'beta') AND v_val NOT IN ('yes', 'no') THEN
      RAISE EXCEPTION 'invalid_filter:%', v_key;
    ELSIF v_key = 'stopped_at' AND v_val !~ '^([a-z_]{1,40}|none)$' THEN
      RAISE EXCEPTION 'invalid_filter:stopped_at';
    ELSIF v_key = 'language' AND v_val !~ '^[a-z]{2,3}$' THEN
      RAISE EXCEPTION 'invalid_filter:language';
    END IF;
  END LOOP;
  PERFORM public.admin_people_filter_check(f - ARRAY['signed_up', 'stopped_at', 'upcoming_ticket', 'language', 'beta']);
  RETURN f;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_filter_check(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_filter_check(jsonb) TO authenticated, service_role;

-- Does a filter narrow anything? (every value blank or 'all' = no)
CREATE FUNCTION public.admin_audience_filter_is_empty(f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$
  SELECT f IS NULL OR jsonb_typeof(f) <> 'object' OR NOT EXISTS (
    SELECT 1 FROM jsonb_each(f) e
     WHERE jsonb_typeof(e.value) <> 'null' AND btrim(e.value #>> '{}') NOT IN ('', 'all'))
$$;
REVOKE ALL ON FUNCTION public.admin_audience_filter_is_empty(jsonb) FROM PUBLIC, anon, authenticated;

-- A stored definition: {"v":1,"lists":[uuid],"exclude_lists":[uuid],"rules":[filter]} (spec 5.3).
CREATE FUNCTION public.admin_audience_definition_check(d jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_part text;
  v_arr jsonb;
  v_el jsonb;
  v_out jsonb := jsonb_build_object('v', 1);
  v_rules jsonb := '[]'::jsonb;
  v_any_rule boolean := false;
  v_list public.admin_audience_lists;
BEGIN
  IF d IS NULL OR jsonb_typeof(d) <> 'object' THEN RAISE EXCEPTION 'audience_definition_invalid:shape'; END IF;
  FOR v_key IN SELECT jsonb_object_keys(d) LOOP
    IF v_key NOT IN ('v', 'lists', 'exclude_lists', 'rules') THEN
      RAISE EXCEPTION 'audience_definition_invalid:%', v_key;
    END IF;
  END LOOP;
  IF d ? 'v' AND d -> 'v' <> '1'::jsonb THEN RAISE EXCEPTION 'audience_definition_invalid:v'; END IF;
  FOREACH v_part IN ARRAY ARRAY['lists', 'exclude_lists'] LOOP
    v_arr := COALESCE(d -> v_part, '[]'::jsonb);
    IF jsonb_typeof(v_arr) <> 'array' THEN RAISE EXCEPTION 'audience_definition_invalid:%', v_part; END IF;
    IF jsonb_array_length(v_arr) > 20 THEN RAISE EXCEPTION 'audience_definition_invalid:too_many_lists'; END IF;
    FOR v_el IN SELECT value FROM jsonb_array_elements(v_arr) LOOP
      IF jsonb_typeof(v_el) <> 'string'
         OR (v_el #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'audience_definition_invalid:list_id';
      END IF;
      SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = (v_el #>> '{}')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'audience_definition_invalid:list_unknown'; END IF;
      IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'audience_definition_invalid:list_archived'; END IF;
    END LOOP;
    v_out := v_out || jsonb_build_object(v_part,
      COALESCE((SELECT jsonb_agg(DISTINCT lower(x #>> '{}')) FROM jsonb_array_elements(v_arr) x), '[]'::jsonb));
  END LOOP;
  v_arr := COALESCE(d -> 'rules', '[]'::jsonb);
  IF jsonb_typeof(v_arr) <> 'array' OR jsonb_array_length(v_arr) > 5 THEN
    RAISE EXCEPTION 'audience_definition_invalid:rules';
  END IF;
  FOR v_el IN SELECT value FROM jsonb_array_elements(v_arr) LOOP
    PERFORM public.admin_audience_filter_check(v_el);
    IF NOT public.admin_audience_filter_is_empty(v_el) THEN
      v_any_rule := true;
      v_rules := v_rules || jsonb_build_array(v_el);
    END IF;
  END LOOP;
  IF jsonb_array_length(v_out -> 'lists') = 0 AND NOT v_any_rule THEN RAISE EXCEPTION 'audience_empty'; END IF;
  RETURN v_out || jsonb_build_object('rules', v_rules);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_definition_check(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_definition_check(jsonb) TO service_role;

-- An expanded definition (what the server resolves and stores on a campaign):
--   {"lists":[{"id","revision"}],"exclude_lists":[{"id","revision"}],"rules":[filter, up to 10],"goal":filter|null}
CREATE FUNCTION public.admin_audience_expanded_check(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_part text;
  v_arr jsonb;
  v_el jsonb;
  v_out jsonb := '{}'::jsonb;
  v_rules jsonb := '[]'::jsonb;
  v_goal jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'audience_definition_invalid:shape'; END IF;
  FOREACH v_part IN ARRAY ARRAY['lists', 'exclude_lists'] LOOP
    v_arr := COALESCE(p -> v_part, '[]'::jsonb);
    IF jsonb_typeof(v_arr) <> 'array' THEN RAISE EXCEPTION 'audience_definition_invalid:%', v_part; END IF;
    IF jsonb_array_length(v_arr) > 20 THEN RAISE EXCEPTION 'audience_definition_invalid:too_many_lists'; END IF;
    FOR v_el IN SELECT value FROM jsonb_array_elements(v_arr) LOOP
      IF jsonb_typeof(v_el) <> 'object'
         OR COALESCE(v_el ->> 'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR COALESCE(v_el ->> 'revision', '') !~ '^[1-9][0-9]{0,8}$' THEN
        RAISE EXCEPTION 'audience_definition_invalid:list_ref';
      END IF;
    END LOOP;
    v_out := v_out || jsonb_build_object(v_part, COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', lower(x ->> 'id'), 'revision', (x ->> 'revision')::integer))
        FROM jsonb_array_elements(v_arr) x), '[]'::jsonb));
  END LOOP;
  v_arr := COALESCE(p -> 'rules', '[]'::jsonb);
  IF jsonb_typeof(v_arr) <> 'array' OR jsonb_array_length(v_arr) > 10 THEN
    RAISE EXCEPTION 'audience_definition_invalid:rules';
  END IF;
  FOR v_el IN SELECT value FROM jsonb_array_elements(v_arr) LOOP
    PERFORM public.admin_audience_filter_check(v_el);
    IF NOT public.admin_audience_filter_is_empty(v_el) THEN v_rules := v_rules || jsonb_build_array(v_el); END IF;
  END LOOP;
  v_goal := p -> 'goal';
  IF v_goal IS NOT NULL AND jsonb_typeof(v_goal) <> 'null' THEN
    PERFORM public.admin_audience_filter_check(v_goal);
    IF public.admin_audience_filter_is_empty(v_goal) THEN v_goal := NULL; END IF;
  ELSE
    v_goal := NULL;
  END IF;
  -- Never everyone by accident: Everyone is its own mode in admin-send-email.
  IF jsonb_array_length(v_out -> 'lists') = 0 AND jsonb_array_length(v_rules) = 0 THEN
    RAISE EXCEPTION 'audience_empty';
  END IF;
  RETURN v_out || jsonb_build_object('rules', v_rules, 'goal', COALESCE(v_goal, 'null'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_expanded_check(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_expanded_check(jsonb) TO service_role;

-- Who holds a live ticket for a date still to come (computed once per call, never per row): the buyer's and
-- holder's user ids, and the ticket's email (holder, else attendee, else buyer).
CREATE FUNCTION public.admin_audience_upcoming(OUT users uuid[], OUT emails text[])
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  WITH live AS (
    SELECT o.buyer_user_id, t.holder_user_id,
           COALESCE(NULLIF(lower(btrim(t.holder_email)), ''), NULLIF(lower(btrim(t.attendee_email)), ''),
                    NULLIF(lower(btrim(o.buyer_email)), '')) AS email
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id
     WHERE o.payment_status = 'paid'
       AND t.status <> 'void'
       AND EXISTS (SELECT 1 FROM public.event_dates d
                    WHERE d.event_id = t.event_id AND d.cancelled_at IS NULL
                      AND COALESCE(d.end_at, d.start_at) > now()))
  SELECT COALESCE((SELECT array_agg(DISTINCT u) FROM (SELECT buyer_user_id AS u FROM live UNION SELECT holder_user_id FROM live) x
                    WHERE u IS NOT NULL), '{}'::uuid[]),
         COALESCE((SELECT array_agg(DISTINCT email) FROM live WHERE email IS NOT NULL), '{}'::text[])
$$;
REVOKE ALL ON FUNCTION public.admin_audience_upcoming() FROM PUBLIC, anon, authenticated;

-- Does a row fail any of the five audience-only keys of a filter?
CREATE FUNCTION public.admin_audience_row_extra_fails(r public.admin_people_journey_row, f jsonb,
                                                      p_upcoming_users uuid[], p_upcoming_emails text[])
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT
    (CASE public.admin_people_fv(f, 'signed_up')
       WHEN 'yes' THEN NOT (r.user_id IS NOT NULL AND COALESCE(r.app_status IN ('explorer', 'host', 'both'), false))
       WHEN 'no'  THEN (r.user_id IS NOT NULL AND COALESCE(r.app_status IN ('explorer', 'host', 'both'), false))
       ELSE false END)
    OR (CASE WHEN public.admin_people_fv(f, 'stopped_at') IS NULL THEN false
             WHEN public.admin_people_fv(f, 'stopped_at') = 'none'
               THEN NOT (r.explorer_stage IS NOT DISTINCT FROM 'signing_up' AND r.explorer_stopped_step_key IS NULL)
             ELSE NOT (r.explorer_stage IS NOT DISTINCT FROM 'signing_up'
                       AND r.explorer_stopped_step_key IS NOT DISTINCT FROM public.admin_people_fv(f, 'stopped_at')) END)
    OR (CASE public.admin_people_fv(f, 'upcoming_ticket')
       WHEN 'yes' THEN NOT ((r.user_id IS NOT NULL AND r.user_id = ANY (p_upcoming_users))
                            OR (r.email IS NOT NULL AND lower(btrim(r.email)) = ANY (p_upcoming_emails)))
       WHEN 'no'  THEN ((r.user_id IS NOT NULL AND r.user_id = ANY (p_upcoming_users))
                        OR (r.email IS NOT NULL AND lower(btrim(r.email)) = ANY (p_upcoming_emails)))
       ELSE false END)
    OR (CASE WHEN public.admin_people_fv(f, 'language') IS NULL THEN false
             ELSE lower(btrim(COALESCE(r.preferred_language, ''))) IS DISTINCT FROM public.admin_people_fv(f, 'language') END)
    OR (CASE public.admin_people_fv(f, 'beta')
       WHEN 'yes' THEN NOT COALESCE(r.is_beta_tester, false)
       WHEN 'no'  THEN COALESCE(r.is_beta_tester, false)
       ELSE false END)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_row_extra_fails(public.admin_people_journey_row, jsonb, uuid[], text[])
  FROM PUBLIC, anon, authenticated;

-- A row passes every rule. The 16 People keys go through admin_people_row_fails unchanged (so their counts equal
-- People's). For a list-based audience the track bit is masked when a rule has no track, so staff/test on a list
-- reach the edge snapshot and are counted as "staff and test" instead of vanishing.
CREATE FUNCTION public.admin_audience_row_ok(r public.admin_people_journey_row, p_rules jsonb, p_has_lists boolean,
                                             p_upcoming_users uuid[], p_upcoming_emails text[])
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_rules, '[]'::jsonb)) ru(f)
     WHERE (public.admin_people_row_fails(r, ru.f)
              & (CASE WHEN p_has_lists AND public.admin_people_fv(ru.f, 'track') IS NULL THEN ~1 ELSE ~0 END)) <> 0
        OR public.admin_audience_row_extra_fails(r, ru.f, p_upcoming_users, p_upcoming_emails))
$$;
REVOKE ALL ON FUNCTION public.admin_audience_row_ok(public.admin_people_journey_row, jsonb, boolean, uuid[], text[])
  FROM PUBLIC, anon, authenticated;

-- Has a row reached the goal? (a goal with no track ignores the track)
CREATE FUNCTION public.admin_audience_row_goal(r public.admin_people_journey_row, p_goal jsonb,
                                               p_upcoming_users uuid[], p_upcoming_emails text[])
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN public.admin_audience_filter_is_empty(p_goal) THEN false
         ELSE (public.admin_people_row_fails(r, p_goal)
                 & (CASE WHEN public.admin_people_fv(p_goal, 'track') IS NULL THEN ~1 ELSE ~0 END)) = 0
              AND NOT public.admin_audience_row_extra_fails(r, p_goal, p_upcoming_users, p_upcoming_emails) END
$$;
REVOKE ALL ON FUNCTION public.admin_audience_row_goal(public.admin_people_journey_row, jsonb, uuid[], text[])
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_audience_uses_upcoming(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$ SELECT COALESCE(p::text ~ '"upcoming_ticket"\s*:\s*"(yes|no)"', false) $$;
REVOKE ALL ON FUNCTION public.admin_audience_uses_upcoming(jsonb) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 4. Resolve and count (service role only).
--------------------------------------------------------------------------------
-- The People rows an expanded definition reaches, one per person_key, ordered by person_key, each flagged
-- goal_reached (flagged, not removed, so the count can say why). p_emails narrows the answer to those addresses
-- (the goal check before each batch). Only People rows come back: a list row that matched nobody never does
-- (I-4959-LIST-NEVER-WIDENS).
CREATE FUNCTION public.admin_audience_resolve(p_def jsonb, p_emails text[] DEFAULT NULL)
RETURNS TABLE (
  person_key text, user_id uuid, email text, name text, first_name text, display_name text,
  username text, phone_e164 text, segment text, app_status text, is_internal boolean,
  has_explorer boolean, is_ticket_holder boolean, in_ticket_buyer_segment boolean,
  tickets_count integer, orders_count integer, spent jsonb, last_spent_cents bigint,
  last_currency text, first_purchase_at timestamptz, last_purchase_at timestamptz,
  last_event_city text, event_cities text[], country text, marketing_consent text,
  brand_ids uuid[], brands jsonb, created_at timestamptz, preferred_language text,
  has_completed_onboarding boolean, email_verified boolean, active boolean, is_beta_tester boolean,
  is_host_contact boolean, host_brand_ids uuid[], host_brands jsonb, host_city text,
  host_contact_added_at timestamptz, consent_basis text,
  joined_at timestamptz, person_kind text, explorer_stage text, explorer_stopped_step smallint,
  explorer_stopped_step_key text, host_checklist jsonb, host_next_step text,
  brand_setup_furthest_step smallint, brand_setup_furthest_step_key text, source text,
  source_confidence text, source_detail text, signup_surface text, sign_in_method text, city text,
  city_source text, country_source text, last_active_at timestamptz, activity_status text,
  rsvp_count integer, experience_count integer, ticket_count integer, saves_count integer,
  friends_count integer, brand_count integer, first_brand_at timestamptz, published_count integer,
  bank_connected boolean, payout_countries text[], first_sale_at timestamptz, emails_ok boolean,
  goal_reached boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
DECLARE
  v_def jsonb;
  v_has_lists boolean;
  v_users uuid[] := '{}'::uuid[];
  v_emails text[] := '{}'::text[];
  v_only text[];
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  v_def := public.admin_audience_expanded_check(p_def);
  v_has_lists := jsonb_array_length(v_def -> 'lists') > 0;
  IF public.admin_audience_uses_upcoming(v_def) THEN
    SELECT u.users, u.emails INTO v_users, v_emails FROM public.admin_audience_upcoming() u;
  END IF;
  IF p_emails IS NOT NULL THEN
    IF cardinality(p_emails) > 1000 THEN RAISE EXCEPTION 'audience_definition_invalid:emails'; END IF;
    SELECT COALESCE(array_agg(DISTINCT lower(btrim(e))), '{}'::text[]) INTO v_only FROM unnest(p_emails) e;
  END IF;
  RETURN QUERY
  WITH j AS MATERIALIZED (
    SELECT x AS r, x.person_key AS pk, lower(btrim(x.email)) AS em FROM public.admin_people_journey_rows() x
  ),
  inc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  inc_keys AS (
    SELECT i.mk AS pk FROM inc i WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = i.mk)
    UNION
    SELECT j.pk FROM inc i JOIN j ON j.em = i.me
     WHERE i.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = i.mk)
  ),
  exc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'exclude_lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  exc_keys AS (
    SELECT e.mk AS pk FROM exc e WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = e.mk)
    UNION
    SELECT j.pk FROM exc e JOIN j ON j.em = e.me
     WHERE e.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = e.mk)
  ),
  picked AS (
    SELECT DISTINCT ON (j.pk) j.r, j.pk
      FROM j
     WHERE (NOT v_has_lists OR EXISTS (SELECT 1 FROM inc_keys k WHERE k.pk = j.pk))
       AND NOT EXISTS (SELECT 1 FROM exc_keys k WHERE k.pk = j.pk)
       AND (v_only IS NULL OR j.em = ANY (v_only))
       AND public.admin_audience_row_ok(j.r, v_def -> 'rules', v_has_lists, v_users, v_emails)
     ORDER BY j.pk
  )
  SELECT (p.r).*, public.admin_audience_row_goal(p.r, v_def -> 'goal', v_users, v_emails)
    FROM picked p
   ORDER BY p.pk;
END;
$$;
COMMENT ON FUNCTION public.admin_audience_resolve(jsonb, text[]) IS
  '#4959: the People rows an expanded audience definition reaches (lists, exclude lists, rules), flagged goal_reached. Service role only.';
REVOKE ALL ON FUNCTION public.admin_audience_resolve(jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_resolve(jsonb, text[]) TO service_role;

-- Many counts in one read of the People rows: {"<key>": expanded definition} -> {"<key>": {matched, goal_reached}}.
-- The People rows are read once into a temporary table; each definition is then counted in its own statement, so
-- memory stays that of one audience however many the picker shows (one query over every definition at once was
-- killed for memory on a 7,500-person local stack). VOLATILE only because it creates that temporary table.
CREATE FUNCTION public.admin_audience_match_counts(p_defs jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_defs jsonb := '{}'::jsonb;
  v_key text;
  v_val jsonb;
  v_def jsonb;
  v_has_lists boolean;
  v_users uuid[] := '{}'::uuid[];
  v_emails text[] := '{}'::text[];
  v_n bigint;
  v_g bigint;
  v_rule jsonb;
  v_goal jsonb;
  v_mask integer;
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_defs IS NULL OR jsonb_typeof(p_defs) <> 'object' THEN RAISE EXCEPTION 'audience_definition_invalid:shape'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_defs)) > 80 THEN RAISE EXCEPTION 'audience_definition_invalid:too_many'; END IF;
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(p_defs) LOOP
    v_defs := v_defs || jsonb_build_object(v_key, public.admin_audience_expanded_check(v_val));
  END LOOP;
  IF v_defs = '{}'::jsonb THEN RETURN v_out; END IF;
  IF public.admin_audience_uses_upcoming(v_defs) THEN
    SELECT u.users, u.emails INTO v_users, v_emails FROM public.admin_audience_upcoming() u;
  END IF;

  IF to_regclass('pg_temp.tmp_4959_people') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_people; END IF;
  CREATE TEMP TABLE tmp_4959_people ON COMMIT DROP AS
    SELECT x AS r, x.person_key AS pk, lower(btrim(x.email)) AS em FROM public.admin_people_journey_rows() x;
  CREATE INDEX ON tmp_4959_people (pk);
  CREATE INDEX ON tmp_4959_people (em);
  ANALYZE tmp_4959_people;

  IF to_regclass('pg_temp.tmp_4959_cand') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_cand; END IF;
  CREATE TEMP TABLE tmp_4959_cand (pk text PRIMARY KEY) ON COMMIT DROP;

  FOR v_key, v_def IN SELECT key, value FROM jsonb_each(v_defs) LOOP
    v_has_lists := jsonb_array_length(v_def -> 'lists') > 0;
    TRUNCATE tmp_4959_cand;
    -- Who the lists hold (or everyone), less the exclude lists. A list person whose key changed (e: -> u:) is
    -- found again by email, as in admin_audience_resolve.
    WITH mem AS (
      SELECT DISTINCT l.kind, m.person_key AS mk, lower(btrim(m.matched_email)) AS me
        FROM (SELECT 'inc'::text AS kind, x.id, x.revision FROM jsonb_to_recordset(v_def -> 'lists') x(id uuid, revision integer)
              UNION ALL
              SELECT 'exc', x.id, x.revision FROM jsonb_to_recordset(v_def -> 'exclude_lists') x(id uuid, revision integer)) l
        JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
    ),
    keys AS (
      SELECT mm.kind, mm.mk AS pk FROM mem mm WHERE EXISTS (SELECT 1 FROM tmp_4959_people t WHERE t.pk = mm.mk)
      UNION
      SELECT mm.kind, t.pk FROM mem mm JOIN tmp_4959_people t ON t.em = mm.me
       WHERE mm.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tmp_4959_people t2 WHERE t2.pk = mm.mk)
    )
    INSERT INTO tmp_4959_cand (pk)
    SELECT t.pk FROM tmp_4959_people t
     WHERE (NOT v_has_lists OR EXISTS (SELECT 1 FROM keys k WHERE k.kind = 'inc' AND k.pk = t.pk))
       AND NOT EXISTS (SELECT 1 FROM keys k WHERE k.kind = 'exc' AND k.pk = t.pk)
    ON CONFLICT (pk) DO NOTHING;
    -- Each rule narrows the set. Its keys are read once into plain values, so the People test inlines
    -- (admin_people_row_fails_p, the same predicate People counts with) instead of a call per person.
    FOR v_rule IN SELECT value FROM jsonb_array_elements(v_def -> 'rules') LOOP
      v_mask := CASE WHEN v_has_lists AND public.admin_people_fv(v_rule, 'track') IS NULL THEN ~1 ELSE ~0 END;
      DELETE FROM tmp_4959_cand c
       USING tmp_4959_people t
       WHERE t.pk = c.pk
         AND ((((public.admin_people_row_fails_p(t.r,
                  public.admin_people_fv(v_rule, 'track'), public.admin_people_fv(v_rule, 'explorer_stage'),
                  public.admin_people_fv(v_rule, 'host_next_step'), public.admin_people_fv(v_rule, 'stopped_step'),
                  public.admin_people_fv(v_rule, 'source'), public.admin_people_fv(v_rule, 'activity_status'),
                  public.admin_people_fv(v_rule, 'country'), public.admin_people_fv(v_rule, 'city'),
                  public.admin_people_fv(v_rule, 'payout_country'), public.admin_people_fv(v_rule, 'bank_connected'),
                  public.admin_people_fv(v_rule, 'joined_window'), public.admin_people_fv(v_rule, 'joined_from'),
                  public.admin_people_fv(v_rule, 'joined_to'), public.admin_people_fv(v_rule, 'brand_id'),
                  public.admin_people_fv(v_rule, 'emails_ok'))
                | public.admin_people_row_search_fails(t.r, public.admin_people_fv(v_rule, 'search'))) & v_mask) <> 0)
              OR public.admin_audience_row_extra_fails(t.r, v_rule, v_users, v_emails));
    END LOOP;
    SELECT count(*) INTO v_n FROM tmp_4959_cand;
    v_g := 0;
    v_goal := v_def -> 'goal';
    IF v_n > 0 AND NOT public.admin_audience_filter_is_empty(v_goal) THEN
      v_mask := CASE WHEN public.admin_people_fv(v_goal, 'track') IS NULL THEN ~1 ELSE ~0 END;
      SELECT count(*) INTO v_g
        FROM tmp_4959_cand c JOIN tmp_4959_people t ON t.pk = c.pk
       WHERE (((public.admin_people_row_fails_p(t.r,
                 public.admin_people_fv(v_goal, 'track'), public.admin_people_fv(v_goal, 'explorer_stage'),
                 public.admin_people_fv(v_goal, 'host_next_step'), public.admin_people_fv(v_goal, 'stopped_step'),
                 public.admin_people_fv(v_goal, 'source'), public.admin_people_fv(v_goal, 'activity_status'),
                 public.admin_people_fv(v_goal, 'country'), public.admin_people_fv(v_goal, 'city'),
                 public.admin_people_fv(v_goal, 'payout_country'), public.admin_people_fv(v_goal, 'bank_connected'),
                 public.admin_people_fv(v_goal, 'joined_window'), public.admin_people_fv(v_goal, 'joined_from'),
                 public.admin_people_fv(v_goal, 'joined_to'), public.admin_people_fv(v_goal, 'brand_id'),
                 public.admin_people_fv(v_goal, 'emails_ok'))
               | public.admin_people_row_search_fails(t.r, public.admin_people_fv(v_goal, 'search'))) & v_mask) = 0)
         AND NOT public.admin_audience_row_extra_fails(t.r, v_goal, v_users, v_emails);
    END IF;
    v_out := v_out || jsonb_build_object(v_key, jsonb_build_object('matched', v_n, 'goal_reached', v_g));
  END LOOP;
  IF to_regclass('pg_temp.tmp_4959_cand') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_cand; END IF;
  IF to_regclass('pg_temp.tmp_4959_people') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_people; END IF;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_match_counts(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_match_counts(jsonb) TO service_role;

-- Per list revision: rows that are never sent (not in People, invalid, duplicate). {"<id>": <revision>}.
CREATE FUNCTION public.admin_audience_list_stats(p_list_revisions jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_out jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_list_revisions IS NULL OR jsonb_typeof(p_list_revisions) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  SELECT COALESCE(jsonb_object_agg(e.key, jsonb_build_object(
           'not_found', (SELECT count(*) FROM public.admin_audience_list_members m
                          WHERE m.list_id = e.key::uuid AND m.revision = (e.value #>> '{}')::integer AND m.status = 'not_found'),
           'invalid', (SELECT count(*) FROM public.admin_audience_list_members m
                        WHERE m.list_id = e.key::uuid AND m.revision = (e.value #>> '{}')::integer AND m.status = 'invalid'),
           'duplicate', (SELECT count(*) FROM public.admin_audience_list_members m
                          WHERE m.list_id = e.key::uuid AND m.revision = (e.value #>> '{}')::integer AND m.status = 'duplicate'))),
         '{}'::jsonb)
    INTO v_out
    FROM jsonb_each(p_list_revisions) e
   WHERE e.key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND (e.value #>> '{}') ~ '^[1-9][0-9]{0,8}$';
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_stats(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_stats(jsonb) TO service_role;

--------------------------------------------------------------------------------
-- 5. Audiences, plays and groups (read: teammates; write: full admins).
--------------------------------------------------------------------------------
CREATE FUNCTION public.admin_audience_snapshot(a public.admin_audiences) RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('name', a.name, 'description', a.description, 'group_id', a.group_id,
                            'definition', a.definition, 'goal', a.goal, 'goal_label', a.goal_label,
                            'message', a.message, 'archived', a.archived_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_snapshot(public.admin_audiences) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_audience_json(a public.admin_audiences) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'name', a.name, 'description', a.description,
    'group_id', a.group_id, 'group_name', (SELECT g.name FROM public.admin_play_groups g WHERE g.id = a.group_id),
    'definition', a.definition, 'goal', a.goal, 'goal_label', a.goal_label, 'message', a.message,
    'built_in', a.built_in, 'archived_at', a.archived_at, 'archived_by', a.archived_by, 'revision', a.revision,
    'created_by', a.created_by, 'created_at', a.created_at,
    'updated_by', COALESCE(a.updated_by, a.created_by),
    'updated_by_name', public.ops_name(COALESCE(a.updated_by, a.created_by)),
    'updated_at', a.updated_at)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_json(public.admin_audiences) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_audience_list_json(l public.admin_audience_lists) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', l.id, 'name', l.name, 'source', l.source, 'file_name', l.file_name, 'revision', l.revision,
    'built_at', l.built_at, 'built_by', l.built_by, 'built_by_name', public.ops_name(l.built_by),
    'rows_total', l.rows_total, 'matched', l.matched, 'not_found', l.not_found, 'invalid', l.invalid,
    'duplicate', l.duplicate, 'archived_at', l.archived_at)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_json(public.admin_audience_lists) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_audiences_list(p_include_archived boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_admin boolean;
BEGIN
  PERFORM public.admin_audience_assert_teammate();
  v_admin := COALESCE(public.is_admin_user(), false);
  RETURN jsonb_build_object(
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'position', g.position)
                                         ORDER BY g.position, g.name)
                          FROM public.admin_play_groups g), '[]'::jsonb),
    'audiences', COALESCE((SELECT jsonb_agg(public.admin_audience_json(a) ORDER BY a.kind DESC, a.name)
                             FROM public.admin_audiences a
                            WHERE a.archived_at IS NULL OR (p_include_archived AND v_admin)), '[]'::jsonb),
    'lists', COALESCE((SELECT jsonb_agg(public.admin_audience_list_json(l) ORDER BY l.name)
                         FROM public.admin_audience_lists l
                        WHERE l.archived_at IS NULL OR (p_include_archived AND v_admin)), '[]'::jsonb),
    'can_manage', v_admin);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audiences_list(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audiences_list(boolean) TO authenticated, service_role;

CREATE FUNCTION public.admin_play_group_save(p_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_group public.admin_play_groups;
BEGIN
  IF char_length(v_name) NOT BETWEEN 1 AND 40 THEN RAISE EXCEPTION 'group_name_invalid' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_group FROM public.admin_play_groups g WHERE lower(btrim(g.name)) = lower(v_name);
  IF NOT FOUND THEN
    INSERT INTO public.admin_play_groups (name, position, created_by)
    VALUES (v_name, COALESCE((SELECT max(g.position) FROM public.admin_play_groups g), 0) + 10, v_actor)
    RETURNING * INTO v_group;
    PERFORM public.admin_audience_audit(v_actor, 'email_play_group_create', 'email_play_group', v_group.id,
                                        jsonb_build_object('fields', jsonb_build_array('name')));
  END IF;
  RETURN jsonb_build_object('id', v_group.id, 'name', v_group.name, 'position', v_group.position);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_play_group_save(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_play_group_save(text) TO authenticated;

CREATE FUNCTION public.admin_audience_save(p_id uuid, p_expected_revision integer, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
  v_old jsonb;
  v_kind text;
  v_name text;
  v_desc text;
  v_message text;
  v_goal_label text;
  v_group uuid;
  v_def jsonb;
  v_goal jsonb;
  v_action text;
  v_changed jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RAISE EXCEPTION 'audience_payload_invalid' USING ERRCODE = '22023'; END IF;
  v_name := btrim(regexp_replace(COALESCE(p_payload ->> 'name', ''), '\s+', ' ', 'g'));
  IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'audience_name_invalid' USING ERRCODE = '22023'; END IF;
  v_desc := btrim(COALESCE(p_payload ->> 'description', ''));
  IF char_length(v_desc) > 200 THEN RAISE EXCEPTION 'audience_description_invalid' USING ERRCODE = '22023'; END IF;
  v_message := btrim(COALESCE(p_payload ->> 'message', ''));
  IF char_length(v_message) > 500 THEN RAISE EXCEPTION 'audience_message_invalid' USING ERRCODE = '22023'; END IF;
  v_goal_label := NULLIF(btrim(COALESCE(p_payload ->> 'goal_label', '')), '');
  IF char_length(v_goal_label) > 60 THEN RAISE EXCEPTION 'audience_goal_label_invalid' USING ERRCODE = '22023'; END IF;
  v_def := public.admin_audience_definition_check(p_payload -> 'definition');
  v_goal := p_payload -> 'goal';
  IF v_goal IS NULL OR jsonb_typeof(v_goal) = 'null' OR public.admin_audience_filter_is_empty(v_goal) THEN
    v_goal := NULL;
  ELSE
    v_goal := public.admin_audience_filter_check(v_goal);
  END IF;

  IF p_id IS NULL THEN
    v_kind := p_payload ->> 'kind';
    IF v_kind IS NULL OR v_kind NOT IN ('play', 'audience') THEN RAISE EXCEPTION 'audience_kind_invalid' USING ERRCODE = '22023'; END IF;
  ELSE
    SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
    IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'stale_revision' USING ERRCODE = '40001',
        DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                    'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                    'updated_at', v_row.updated_at)::text;
    END IF;
    IF v_row.archived_at IS NOT NULL THEN RAISE EXCEPTION 'audience_archived' USING ERRCODE = '22023'; END IF;
    v_kind := v_row.kind;
  END IF;

  IF v_kind = 'play' THEN
    IF COALESCE(p_payload ->> 'group_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR NOT EXISTS (SELECT 1 FROM public.admin_play_groups g WHERE g.id = (p_payload ->> 'group_id')::uuid) THEN
      RAISE EXCEPTION 'audience_group_invalid' USING ERRCODE = '22023';
    END IF;
    v_group := (p_payload ->> 'group_id')::uuid;
  ELSE
    v_group := NULL;
  END IF;

  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO public.admin_audiences (kind, name, description, group_id, definition, goal, goal_label, message,
                                          created_by, updated_by)
      VALUES (v_kind, v_name, v_desc, v_group, v_def, v_goal, v_goal_label, v_message, v_actor, v_actor)
      RETURNING * INTO v_row;
      v_action := CASE WHEN p_payload ->> 'source' = 'migrate' THEN 'migrate' ELSE 'create' END;
      v_changed := '["name","description","group","definition","goal","goal_label","message"]'::jsonb;
    ELSE
      v_old := public.admin_audience_snapshot(v_row);
      UPDATE public.admin_audiences a
         SET name = v_name, description = v_desc, group_id = v_group, definition = v_def, goal = v_goal,
             goal_label = v_goal_label, message = v_message, revision = a.revision + 1,
             updated_by = v_actor, updated_at = now()
       WHERE a.id = p_id
      RETURNING * INTO v_row;
      v_action := 'edit';
      SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb) INTO v_changed
        FROM unnest(ARRAY['name', 'description', 'group_id', 'definition', 'goal', 'goal_label', 'message']) k
       WHERE (v_old -> k) IS DISTINCT FROM (public.admin_audience_snapshot(v_row) -> k);
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;

  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by)
  VALUES (v_row.id, v_row.revision, v_action, public.admin_audience_snapshot(v_row), v_actor);
  PERFORM public.admin_audience_audit(v_actor, 'email_audience_' || CASE WHEN p_id IS NULL THEN 'create' ELSE 'edit' END,
                                      'email_audience', v_row.id, jsonb_build_object('fields', v_changed, 'kind', v_row.kind,
                                                                                      'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_save(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_save(uuid, integer, jsonb) TO authenticated;

CREATE FUNCTION public.admin_audience_archive(p_id uuid, p_expected_revision integer, p_archived boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
BEGIN
  SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = '40001',
      DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                  'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                  'updated_at', v_row.updated_at)::text;
  END IF;
  IF (v_row.archived_at IS NOT NULL) = COALESCE(p_archived, true) THEN RETURN public.admin_audience_json(v_row); END IF;
  IF NOT COALESCE(p_archived, true) THEN
    -- Unarchive: its lists must still be live.
    PERFORM public.admin_audience_definition_check(v_row.definition);
  END IF;
  BEGIN
    UPDATE public.admin_audiences a
       SET archived_at = CASE WHEN COALESCE(p_archived, true) THEN now() END,
           archived_by = CASE WHEN COALESCE(p_archived, true) THEN v_actor END,
           revision = a.revision + 1, updated_by = v_actor, updated_at = now()
     WHERE a.id = p_id
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;
  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by)
  VALUES (v_row.id, v_row.revision, CASE WHEN COALESCE(p_archived, true) THEN 'archive' ELSE 'unarchive' END,
          public.admin_audience_snapshot(v_row), v_actor);
  PERFORM public.admin_audience_audit(v_actor,
    'email_audience_' || CASE WHEN COALESCE(p_archived, true) THEN 'archive' ELSE 'unarchive' END,
    'email_audience', v_row.id, jsonb_build_object('fields', jsonb_build_array('archived'), 'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_archive(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_archive(uuid, integer, boolean) TO authenticated;

CREATE FUNCTION public.admin_audience_history(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.admin_audience_assert_teammate();
  IF NOT EXISTS (SELECT 1 FROM public.admin_audiences a WHERE a.id = p_id) THEN
    RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('revisions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('revision', r.revision, 'action', r.action, 'snapshot', r.snapshot,
                                        'changed_by', r.changed_by, 'changed_by_name', public.ops_name(r.changed_by),
                                        'changed_at', r.changed_at, 'restored_from', r.restored_from)
                     ORDER BY r.revision DESC)
      FROM public.admin_audience_revisions r WHERE r.audience_id = p_id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_history(uuid) TO authenticated;

-- Restore copies an old revision's content (name, words, group, definition, goal) into the row as a NEW revision.
-- Whether the audience is archived is not part of a restore.
CREATE FUNCTION public.admin_audience_restore(p_id uuid, p_revision integer, p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_row public.admin_audiences;
  v_snap jsonb;
  v_def jsonb;
  v_goal jsonb;
  v_group uuid;
BEGIN
  SELECT * INTO v_row FROM public.admin_audiences a WHERE a.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'audience_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = '40001',
      DETAIL = jsonb_build_object('revision', v_row.revision, 'updated_by', COALESCE(v_row.updated_by, v_row.created_by),
                                  'updated_by_name', public.ops_name(COALESCE(v_row.updated_by, v_row.created_by)),
                                  'updated_at', v_row.updated_at)::text;
  END IF;
  SELECT r.snapshot INTO v_snap FROM public.admin_audience_revisions r WHERE r.audience_id = p_id AND r.revision = p_revision;
  IF v_snap IS NULL THEN RAISE EXCEPTION 'revision_not_found' USING ERRCODE = 'P0002'; END IF;
  v_def := public.admin_audience_definition_check(v_snap -> 'definition');
  v_goal := CASE WHEN jsonb_typeof(v_snap -> 'goal') = 'object' AND NOT public.admin_audience_filter_is_empty(v_snap -> 'goal')
                 THEN public.admin_audience_filter_check(v_snap -> 'goal') END;
  v_group := CASE WHEN v_row.kind = 'play' THEN COALESCE((v_snap ->> 'group_id')::uuid, v_row.group_id) END;
  BEGIN
    UPDATE public.admin_audiences a
       SET name = v_snap ->> 'name', description = COALESCE(v_snap ->> 'description', ''), group_id = v_group,
           definition = v_def, goal = v_goal, goal_label = v_snap ->> 'goal_label',
           message = COALESCE(v_snap ->> 'message', ''), revision = a.revision + 1, updated_by = v_actor, updated_at = now()
     WHERE a.id = p_id
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;
  INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by, restored_from)
  VALUES (v_row.id, v_row.revision, 'restore', public.admin_audience_snapshot(v_row), v_actor, p_revision);
  PERFORM public.admin_audience_audit(v_actor, 'email_audience_restore', 'email_audience', v_row.id,
    jsonb_build_object('restored_from', p_revision, 'revision', v_row.revision));
  RETURN public.admin_audience_json(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_restore(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_restore(uuid, integer, integer) TO authenticated;

--------------------------------------------------------------------------------
-- 6. Lists.
--------------------------------------------------------------------------------
-- Check and match rows (spec 7): an email (lower-cased, trimmed, a plain address) matches the People row with that
-- email; else a phone (spaces, dashes and brackets removed, +E.164) matches the one People row with that phone (two
-- or more: not found, never a guess). The same email (or phone when there is no email) again is a duplicate.
CREATE FUNCTION public.admin_audience_list_match(p_rows jsonb)
RETURNS TABLE (row_no integer, input_email text, input_phone text, input_first_name text, status text,
               person_key text, matched_email text)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH raw AS (
    SELECT x.ord::integer AS rn,
           left(NULLIF(btrim(x.v ->> 'email'), ''), 320) AS em_in,
           left(NULLIF(btrim(x.v ->> 'phone'), ''), 32) AS ph_in,
           left(NULLIF(btrim(x.v ->> 'first_name'), ''), 80) AS fn_in,
           char_length(btrim(COALESCE(x.v ->> 'email', ''))) > 320 AS em_long
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY x(v, ord)
  ),
  norm AS (
    SELECT r.*,
           CASE WHEN r.em_in IS NOT NULL AND NOT r.em_long AND lower(r.em_in) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
                THEN lower(r.em_in) END AS em,
           CASE WHEN r.ph_in IS NOT NULL AND translate(regexp_replace(r.ph_in, '[[:space:]]', '', 'g'), '()[]-', '') ~ '^\+[1-9][0-9]{6,14}$'
                THEN translate(regexp_replace(r.ph_in, '[[:space:]]', '', 'g'), '()[]-', '') END AS ph
      FROM raw r
  ),
  ident AS (
    SELECT n.*,
           CASE WHEN n.em_in IS NOT NULL THEN CASE WHEN n.em IS NOT NULL THEN 'e:' || n.em END
                WHEN n.ph_in IS NOT NULL THEN CASE WHEN n.ph IS NOT NULL THEN 'p:' || n.ph END
           END AS idk
      FROM norm n
  ),
  ranked AS (
    SELECT i.*, CASE WHEN i.idk IS NULL THEN 0 ELSE row_number() OVER (PARTITION BY i.idk ORDER BY i.rn) END AS dup_rank
      FROM ident i
  ),
  people AS MATERIALIZED (
    SELECT x.person_key AS pk, lower(btrim(x.email)) AS pem, x.phone_e164 AS pph
      FROM public.admin_people_journey_rows() x
  ),
  by_email AS (
    SELECT DISTINCT ON (p.pem) p.pem, p.pk FROM people p WHERE p.pem IS NOT NULL ORDER BY p.pem, p.pk
  ),
  by_phone AS (
    SELECT p.pph, min(p.pk) AS pk, count(*) AS n, min(p.pem) AS pem FROM people p WHERE p.pph IS NOT NULL GROUP BY p.pph
  )
  SELECT rk.rn, rk.em_in, rk.ph_in, rk.fn_in,
         CASE WHEN rk.idk IS NULL THEN 'invalid'
              WHEN rk.dup_rank > 1 THEN 'duplicate'
              WHEN rk.em IS NOT NULL AND rk.em_in IS NOT NULL THEN CASE WHEN be.pk IS NOT NULL THEN 'matched' ELSE 'not_found' END
              ELSE CASE WHEN bp.pk IS NOT NULL AND bp.n = 1 THEN 'matched' ELSE 'not_found' END
         END,
         CASE WHEN rk.idk IS NULL OR rk.dup_rank > 1 THEN NULL
              WHEN rk.em_in IS NOT NULL THEN be.pk
              WHEN bp.n = 1 THEN bp.pk END,
         CASE WHEN rk.idk IS NULL OR rk.dup_rank > 1 THEN NULL
              WHEN rk.em_in IS NOT NULL THEN be.pem
              WHEN bp.n = 1 THEN bp.pem END
    FROM ranked rk
    LEFT JOIN by_email be ON rk.em_in IS NOT NULL AND be.pem = rk.em
    LEFT JOIN by_phone bp ON rk.em_in IS NULL AND bp.pph = rk.ph
   ORDER BY rk.rn;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_match(jsonb) FROM PUBLIC, anon, authenticated;

-- Build a list from checked rows ([{email, phone, first_name}], at most 5,000 from a paste and 10,000 from a CSV).
-- p_dry_run (the default) writes nothing: "Check rows" shows the counts first. p_list_id null makes a new list;
-- an existing list gets the rows as its next revision.
CREATE FUNCTION public.admin_audience_list_build(p_list_id uuid, p_name text, p_source text, p_file_name text,
                                                 p_rows jsonb, p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_file text := NULLIF(left(btrim(COALESCE(p_file_name, '')), 200), '');
  v_list public.admin_audience_lists;
  v_rev integer := 1;
  v_counts record;
  v_sample jsonb;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('paste', 'csv') THEN RAISE EXCEPTION 'list_source_invalid' USING ERRCODE = '22023'; END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RAISE EXCEPTION 'list_rows_invalid' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'list_empty' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(p_rows) > (CASE WHEN p_source = 'paste' THEN 5000 ELSE 10000 END) THEN
    RAISE EXCEPTION 'list_too_large' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x) <> 'object') THEN
    RAISE EXCEPTION 'list_rows_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(p_dry_run, true) AND char_length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'list_name_invalid' USING ERRCODE = '22023';
  END IF;

  IF to_regclass('pg_temp.tmp_4959_rows') IS NULL THEN
    CREATE TEMP TABLE tmp_4959_rows (row_no integer, input_email text, input_phone text,
      input_first_name text, status text, person_key text, matched_email text) ON COMMIT DROP;
  END IF;
  TRUNCATE tmp_4959_rows;
  INSERT INTO tmp_4959_rows SELECT * FROM public.admin_audience_list_match(p_rows);
  SELECT count(*) AS total, count(*) FILTER (WHERE t.status = 'matched') AS matched,
         count(*) FILTER (WHERE t.status = 'not_found') AS not_found,
         count(*) FILTER (WHERE t.status = 'invalid') AS invalid,
         count(*) FILTER (WHERE t.status = 'duplicate') AS duplicate
    INTO v_counts FROM tmp_4959_rows t;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('row_no', s.row_no, 'email', s.input_email, 'phone', s.input_phone,
                                               'status', s.status) ORDER BY s.row_no), '[]'::jsonb)
    INTO v_sample
    FROM (SELECT * FROM tmp_4959_rows t WHERE t.status IN ('not_found', 'invalid') ORDER BY t.row_no LIMIT 50) s;

  IF NOT COALESCE(p_dry_run, true) THEN
    BEGIN
      IF p_list_id IS NULL THEN
        INSERT INTO public.admin_audience_lists (name, source, file_name, revision, built_at, built_by, rows_total, matched,
                                                 not_found, invalid, duplicate, created_by)
        VALUES (v_name, p_source, v_file, 1, now(), v_actor, v_counts.total, v_counts.matched, v_counts.not_found,
                v_counts.invalid, v_counts.duplicate, v_actor)
        RETURNING * INTO v_list;
      ELSE
        SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
        IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
        UPDATE public.admin_audience_lists l
           SET name = v_name, source = p_source, file_name = v_file, revision = l.revision + 1, built_at = now(),
               built_by = v_actor, rows_total = v_counts.total, matched = v_counts.matched,
               not_found = v_counts.not_found, invalid = v_counts.invalid, duplicate = v_counts.duplicate
         WHERE l.id = p_list_id
        RETURNING * INTO v_list;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
    END;
    v_rev := v_list.revision;
    INSERT INTO public.admin_audience_list_members (list_id, revision, row_no, input_email, input_phone, input_first_name,
                                                    status, person_key, matched_email)
    SELECT v_list.id, v_rev, t.row_no, t.input_email, t.input_phone, t.input_first_name, t.status, t.person_key, t.matched_email
      FROM tmp_4959_rows t;
    PERFORM public.admin_audience_audit(v_actor, 'email_list_build', 'email_list', v_list.id,
      jsonb_build_object('revision', v_rev, 'source', p_source, 'rows', v_counts.total, 'matched', v_counts.matched));
  END IF;

  RETURN jsonb_build_object(
    'dry_run', COALESCE(p_dry_run, true),
    'list', CASE WHEN v_list.id IS NULL THEN NULL ELSE public.admin_audience_list_json(v_list) END,
    'rows_total', v_counts.total, 'matched', v_counts.matched, 'not_found', v_counts.not_found,
    'invalid', v_counts.invalid, 'duplicate', v_counts.duplicate, 'unmatched_rows', v_sample);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_build(uuid, text, text, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_build(uuid, text, text, text, jsonb, boolean) TO authenticated;

-- Rebuild: the same input rows of the current revision, matched against People today, saved as the next revision.
CREATE FUNCTION public.admin_audience_list_rebuild(p_list_id uuid, p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_list public.admin_audience_lists;
  v_rows jsonb;
  v_counts record;
  v_added integer;
  v_removed integer;
BEGIN
  SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_list.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'stale_revision' USING ERRCODE = '40001',
      DETAIL = jsonb_build_object('revision', v_list.revision, 'updated_by', v_list.built_by,
                                  'updated_by_name', public.ops_name(v_list.built_by), 'updated_at', v_list.built_at)::text;
  END IF;
  IF v_list.archived_at IS NOT NULL THEN RAISE EXCEPTION 'list_archived' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('email', m.input_email, 'phone', m.input_phone,
                                               'first_name', m.input_first_name) ORDER BY m.row_no), '[]'::jsonb)
    INTO v_rows
    FROM public.admin_audience_list_members m WHERE m.list_id = p_list_id AND m.revision = v_list.revision;

  IF to_regclass('pg_temp.tmp_4959_rows') IS NULL THEN
    CREATE TEMP TABLE tmp_4959_rows (row_no integer, input_email text, input_phone text,
      input_first_name text, status text, person_key text, matched_email text) ON COMMIT DROP;
  END IF;
  TRUNCATE tmp_4959_rows;
  INSERT INTO tmp_4959_rows SELECT * FROM public.admin_audience_list_match(v_rows);
  SELECT count(*) AS total, count(*) FILTER (WHERE t.status = 'matched') AS matched,
         count(*) FILTER (WHERE t.status = 'not_found') AS not_found,
         count(*) FILTER (WHERE t.status = 'invalid') AS invalid,
         count(*) FILTER (WHERE t.status = 'duplicate') AS duplicate
    INTO v_counts FROM tmp_4959_rows t;
  SELECT count(DISTINCT t.person_key) INTO v_added FROM tmp_4959_rows t
   WHERE t.status = 'matched' AND NOT EXISTS (
     SELECT 1 FROM public.admin_audience_list_members m
      WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched' AND m.person_key = t.person_key);
  SELECT count(DISTINCT m.person_key) INTO v_removed FROM public.admin_audience_list_members m
   WHERE m.list_id = p_list_id AND m.revision = v_list.revision AND m.status = 'matched'
     AND NOT EXISTS (SELECT 1 FROM tmp_4959_rows t WHERE t.status = 'matched' AND t.person_key = m.person_key);

  UPDATE public.admin_audience_lists l
     SET revision = l.revision + 1, built_at = now(), built_by = v_actor, rows_total = v_counts.total,
         matched = v_counts.matched, not_found = v_counts.not_found, invalid = v_counts.invalid,
         duplicate = v_counts.duplicate
   WHERE l.id = p_list_id
  RETURNING * INTO v_list;
  INSERT INTO public.admin_audience_list_members (list_id, revision, row_no, input_email, input_phone, input_first_name,
                                                  status, person_key, matched_email)
  SELECT v_list.id, v_list.revision, t.row_no, t.input_email, t.input_phone, t.input_first_name, t.status, t.person_key,
         t.matched_email
    FROM tmp_4959_rows t;
  PERFORM public.admin_audience_audit(v_actor, 'email_list_rebuild', 'email_list', v_list.id,
    jsonb_build_object('revision', v_list.revision, 'matched', v_counts.matched, 'added', v_added, 'removed', v_removed));
  RETURN jsonb_build_object('list', public.admin_audience_list_json(v_list), 'rows_total', v_counts.total,
                            'matched', v_counts.matched, 'not_found', v_counts.not_found, 'invalid', v_counts.invalid,
                            'duplicate', v_counts.duplicate, 'added', v_added, 'removed', v_removed);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_rebuild(uuid, integer) TO authenticated;

CREATE FUNCTION public.admin_audience_list_archive(p_list_id uuid, p_archived boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_list public.admin_audience_lists;
  v_users text;
BEGIN
  SELECT * INTO v_list FROM public.admin_audience_lists l WHERE l.id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  IF (v_list.archived_at IS NOT NULL) = COALESCE(p_archived, true) THEN RETURN public.admin_audience_list_json(v_list); END IF;
  IF COALESCE(p_archived, true) THEN
    SELECT string_agg(a.name, ', ' ORDER BY a.name) INTO v_users
      FROM public.admin_audiences a
     WHERE a.archived_at IS NULL
       AND (COALESCE(a.definition -> 'lists', '[]'::jsonb) ? p_list_id::text
            OR COALESCE(a.definition -> 'exclude_lists', '[]'::jsonb) ? p_list_id::text);
    IF v_users IS NOT NULL THEN
      RAISE EXCEPTION 'list_in_use: %', v_users USING ERRCODE = '22023';
    END IF;
  END IF;
  BEGIN
    UPDATE public.admin_audience_lists l
       SET archived_at = CASE WHEN COALESCE(p_archived, true) THEN now() END,
           archived_by = CASE WHEN COALESCE(p_archived, true) THEN v_actor END
     WHERE l.id = p_list_id
    RETURNING * INTO v_list;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'name_taken' USING ERRCODE = '23505';
  END;
  PERFORM public.admin_audience_audit(v_actor,
    CASE WHEN COALESCE(p_archived, true) THEN 'email_list_archive' ELSE 'email_list_unarchive' END,
    'email_list', v_list.id, jsonb_build_object('fields', jsonb_build_array('archived')));
  RETURN public.admin_audience_list_json(v_list);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_archive(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_archive(uuid, boolean) TO authenticated;

CREATE FUNCTION public.admin_audience_list_rows(p_list_id uuid, p_status text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rev integer;
BEGIN
  PERFORM public.admin_audience_admin_actor();
  IF p_status IS NULL OR p_status NOT IN ('matched', 'not_found', 'invalid', 'duplicate') THEN
    RAISE EXCEPTION 'list_status_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT l.revision INTO v_rev FROM public.admin_audience_lists l WHERE l.id = p_list_id;
  IF v_rev IS NULL THEN RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('revision', v_rev, 'rows', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('row_no', s.row_no, 'email', s.input_email, 'phone', s.input_phone,
                                        'first_name', s.input_first_name, 'status', s.status) ORDER BY s.row_no)
      FROM (SELECT * FROM public.admin_audience_list_members m
             WHERE m.list_id = p_list_id AND m.revision = v_rev AND m.status = p_status
             ORDER BY m.row_no LIMIT 200) s), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_list_rows(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_rows(uuid, text) TO authenticated;

--------------------------------------------------------------------------------
-- 7. The delivery summary counts people dropped for reaching the goal.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4419_admin_email_delivery_summary(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH d AS (
    SELECT status, last_error, created_at, id
    FROM public.admin_email_recipient_deliveries
    WHERE campaign_id = p_campaign_id
  ), failures AS (
    SELECT
      CASE
        WHEN last_error ~ '^Resend 429' THEN 'rate_limited'
        WHEN last_error ~ '^Resend 40[13]' THEN 'provider_key'
        WHEN last_error ~ '^Resend 422' THEN 'invalid_address'
        WHEN last_error ~ '^Resend 5[0-9][0-9]'
          OR last_error ~* '(timed out|timeout|fetch failed|network|connection (reset|refused|closed))'
          THEN 'provider_down'
        ELSE 'other'
      END AS code,
      last_error, created_at, id
    FROM d
    WHERE status IN ('failed', 'retrying') AND last_error IS NOT NULL
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM d),
    'accepted', (SELECT count(*) FROM d WHERE status = 'accepted'),
    'failed', (SELECT count(*) FROM d WHERE status = 'failed'),
    'pending', (SELECT count(*) FROM d WHERE status IN ('pending', 'sending', 'retrying')),
    'skipped_late', (SELECT count(*) FROM d WHERE status = 'skipped_opt_out'),
    'skipped_goal', (SELECT count(*) FROM d WHERE status = 'skipped_goal'),
    'by_reason', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', g.code, 'count', g.n) ORDER BY g.n DESC, g.code)
      FROM (SELECT code, count(*) AS n FROM failures GROUP BY code) g
    ), '[]'::jsonb),
    'raw', (SELECT left(last_error, 300) FROM failures ORDER BY created_at, id LIMIT 1)
  );
$function$;

REVOKE ALL ON FUNCTION public.issue_4419_admin_email_delivery_summary(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4419_admin_email_delivery_summary(uuid)
  TO service_role;

--------------------------------------------------------------------------------
-- 8. Seed: the three play groups and the ten built-in Activation plays (mingla-admin/src/lib/peopleFilter.js
--    ACTIVATION_PLAYS, verbatim). Their rules already drop anyone who progresses, so they carry no goal.
--------------------------------------------------------------------------------
INSERT INTO public.admin_play_groups (id, name, position, created_by) VALUES
  ('49590000-0000-4000-a000-000000000001', 'Explorers', 10, 'mingla'),
  ('49590000-0000-4000-a000-000000000002', 'Hosts', 20, 'mingla'),
  ('49590000-0000-4000-a000-000000000003', 'No Mingla account yet', 30, 'mingla')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.admin_audiences (id, kind, name, description, group_id, definition, goal, goal_label, message,
                                    built_in, created_by, updated_by)
SELECT s.id::uuid, 'play', s.name, s.who, s.grp::uuid,
       jsonb_build_object('v', 1, 'lists', '[]'::jsonb, 'exclude_lists', '[]'::jsonb, 'rules', jsonb_build_array(s.filter::jsonb)),
       NULL, s.goal, s.message, true, 'mingla', 'mingla'
  FROM (VALUES
    ('49590000-0000-4000-b000-000000000001', '49590000-0000-4000-a000-000000000001', 'Stuck in sign-up',
     'Made an account but stopped during onboarding.', 'Onboarded', '{"track":"signing_up"}',
     'You''re one step away: finish setting up and we''ll show you what''s on near you this weekend.'),
    ('49590000-0000-4000-b000-000000000002', '49590000-0000-4000-a000-000000000001', 'Onboarded, never saved',
     'Finished onboarding, no saves or swipes since.', 'Exploring', '{"track":"explorers","explorer_stage":"onboarded"}',
     'Here are five things happening in your city this week. Save one to get a reminder.'),
    ('49590000-0000-4000-b000-000000000003', '49590000-0000-4000-a000-000000000001', 'Going, now dormant',
     'Had a ticket, RSVP or booking, inactive for 30+ days.', 'Going again',
     '{"track":"explorers","explorer_stage":"going","activity_status":"dormant"}',
     'New events from hosts you''ve been to are live. Take a look.'),
    ('49590000-0000-4000-b000-000000000004', '49590000-0000-4000-a000-000000000002', 'Hosts with no brand',
     'Opened the Host app but never finished creating a brand.', 'Brand created',
     '{"track":"hosts","host_next_step":"create_brand"}',
     'Set up your brand in five minutes, and we''ll help you publish your first event.'),
    ('49590000-0000-4000-b000-000000000005', '49590000-0000-4000-a000-000000000002', 'Brand, no offering',
     'Created a brand, never drafted an event or experience.', 'First draft',
     '{"track":"hosts","host_next_step":"draft_offering"}',
     'Your brand is ready. Here''s a template to draft your first event.'),
    ('49590000-0000-4000-b000-000000000006', '49590000-0000-4000-a000-000000000002', 'Draft, not published',
     'Has a draft, nothing published yet.', 'Published', '{"track":"hosts","host_next_step":"publish"}',
     'Your draft is nearly there. Publish it and start selling today.'),
    ('49590000-0000-4000-b000-000000000007', '49590000-0000-4000-a000-000000000002', 'Published, no bank',
     'Has a live offering but no bank connected, so can''t be paid.', 'Bank connected',
     '{"track":"hosts","host_next_step":"connect_bank"}',
     'You have a live event. Connect your bank so ticket money reaches you after each sale.'),
    ('49590000-0000-4000-b000-000000000008', '49590000-0000-4000-a000-000000000002', 'Bank connected, no sale',
     'Ready to be paid, no ticket sold yet.', 'First sale', '{"track":"hosts","host_next_step":"first_sale"}',
     'Three ways hosts like you got their first ten sales.'),
    ('49590000-0000-4000-b000-000000000009', '49590000-0000-4000-a000-000000000003', 'Ticket buyers, no account',
     'Bought on the web, never made a Mingla account. Marketing consent only.', 'Get the Explorer app',
     '{"track":"no_account_buyers"}',
     'Your tickets live in the Mingla app, plus what''s on next from the hosts you love.'),
    ('49590000-0000-4000-b000-00000000000a', '49590000-0000-4000-a000-000000000003', 'Host contacts, never bought',
     'Uploaded by a host, never bought a ticket, no Mingla account.', 'First ticket',
     '{"track":"no_account_contacts"}',
     'Here''s what''s coming up from hosts in your city. Grab a spot before it sells out.')
  ) AS s(id, grp, name, who, goal, filter, message)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.admin_audience_revisions (audience_id, revision, action, snapshot, changed_by)
SELECT a.id, 1, 'seed', public.admin_audience_snapshot(a), 'mingla'
  FROM public.admin_audiences a
 WHERE a.built_in AND a.id::text LIKE '49590000-0000-4000-b000-%'
ON CONFLICT (audience_id, revision) DO NOTHING;

COMMIT;
