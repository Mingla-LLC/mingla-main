-- MINGLA-INVARIANT: I-3281-EXPERIENCE-PUBLISH-AREA-LINE | issue #3281 | biz_publish_experience stores the first stop's area line in theme.experience_meta.venue_text while the host hides the address, and every hidden-address experience, saved or published, holds the area line, never the street.
\set ON_ERROR_STOP on

-- issue #3281 (20281228023281). Cases:
--   P-1  after the chain, biz_publish_experience calls issue_4420_stored_venue_text
--   P-2  with the writer put back in the shape it can be left in (inside this
--        transaction), a hidden-address publish stores the street: the case is live
--   P-3  issue_3281_experience_venue_area_line_repair() puts the line back; a
--        hidden-address draft then publishes with only the area line
--   P-4  a draft that holds the street is rewritten to the area line
--   P-5  the repair refuses an unknown body; app clients cannot call it; the
--        writer keeps its grants
-- #3281 3d (20290102003281) re-stores venue_text from the saved stops after every
-- save, so P-2 takes that step out too (inside this transaction) to keep the old
-- failure live; issue_3281_3d_stop_address_choice proves the new owner.
-- Fails on revert: without the migration the repair function does not exist.
BEGIN;

INSERT INTO auth.users(id) VALUES ('32817000-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES ('32817000-0000-4000-8000-000000000001');

CREATE FUNCTION pg_temp.as_host() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '32817000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', '32817000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
END $$;

CREATE FUNCTION pg_temp.ok(p_ok boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN RAISE EXCEPTION 'issue #3281 area line FAIL: %', p_label; END IF;
  RAISE NOTICE 'PASS  %', p_label;
END $$;

CREATE FUNCTION pg_temp.raised(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

-- A free one-stop experience whose host has not shown the address.
CREATE FUNCTION pg_temp.payload(p_title text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'title', p_title, 'description', 'A walk through one good place.',
    'currency', 'NGN', 'is_free', true, 'pricing_mode', 'whole', 'whole_price_cents', 0,
    'experience_intents', jsonb_build_array('group-fun'),
    'timezone', 'UTC', 'whenMode', 'single',
    'when', jsonb_build_object('date', to_char(now() + interval '10 days', 'YYYY-MM-DD'),
      'doorsOpen', '18:00', 'endsAt', '20:00'),
    'stops', jsonb_build_array(jsonb_build_object(
      'place_name', 'First', 'ai_description', 'The first stop',
      'address', '1 First Street, Ikeja, Lagos', 'city', 'Lagos', 'country_code', 'ng',
      'place_id', 'p3281-place-1', 'lat', 6.5, 'lng', 3.4, 'stop_order', 0)))
$$;

CREATE FUNCTION pg_temp.draft(p_title text) RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_host();
  RETURN (public.biz_create_experience('32817000-0000-4000-8000-0000000000b1',
    pg_temp.payload(p_title), false)->'event'->>'id')::uuid;
END $$;

CREATE FUNCTION pg_temp.publish(p_event uuid, p_title text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_host();
  PERFORM public.biz_publish_experience(p_event, pg_temp.payload(p_title), true);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.venue_text(p_event uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT theme #>> '{experience_meta,venue_text}' FROM public.events WHERE id = p_event
$$;

INSERT INTO public.brands(id, account_id, name, slug, default_currency, payment_provider,
  payment_country, paystack_subaccount_code)
VALUES ('32817000-0000-4000-8000-0000000000b1', '32817000-0000-4000-8000-000000000001',
  'Area line brand', 'p3281-area-line', 'NGN', 'paystack', 'NG', 'ACCT_p3281');
UPDATE public.brand_team_members
   SET mingla_tos_version_accepted = '1.0', mingla_tos_accepted_at = now()
 WHERE brand_id = '32817000-0000-4000-8000-0000000000b1'
   AND user_id = '32817000-0000-4000-8000-000000000001';

DO $test$
DECLARE
  v_sig regprocedure := 'public.biz_publish_experience(uuid,jsonb,boolean)'::regprocedure;
  v_old text := $old$COALESCE(NULLIF(v_stops->0->>'address', ''), '')$old$;
  v_new text := $new$public.issue_4420_stored_venue_text(theme, v_stops->0)$new$;
  v_acl text;
  v_event uuid;
  v_res text;
BEGIN
  v_acl := (SELECT proacl::text FROM pg_proc WHERE oid = v_sig);

  -- P-1
  PERFORM pg_temp.ok(position(v_new IN pg_get_functiondef(v_sig)) > 0
    AND position(v_old IN pg_get_functiondef(v_sig)) = 0,
    'P-1 biz_publish_experience stores the area line after the chain');

  -- P-2: the writer as it can be left (this transaction only).
  EXECUTE replace(pg_get_functiondef(v_sig), v_new, v_old);
  -- #3281 3d (20290102003281) also put a one-line insertion into the writer and
  -- re-stores venue_text from the saved stops after every save. Take both back
  -- out here (this transaction only), so the writer is exactly the body the
  -- repair knows and the old failure is live again.
  EXECUTE replace(pg_get_functiondef(v_sig),
    E'  PERFORM public.issue_3281_remember_stop_visibility(p_event_id);\n', '');
  CREATE OR REPLACE FUNCTION public.issue_3281_restore_experience_venue_text(p_event_id uuid)
    RETURNS boolean LANGUAGE sql AS 'SELECT false';
  PERFORM pg_temp.ok(md5(pg_get_functiondef(v_sig)) = 'afd8549974954f542696d6e42cc26e9d',
    'P-2 the put-back body matches the md5 the repair accepts, got ' || md5(pg_get_functiondef(v_sig)));
  v_event := pg_temp.draft('Before the repair');
  v_res := pg_temp.publish(v_event, 'Before the repair');
  PERFORM pg_temp.ok(v_res IS NULL AND pg_temp.venue_text(v_event) LIKE '1 First Street%',
    'P-2 without the line, a hidden-address publish stores the street (' || COALESCE(v_res, 'published') || ')');

  -- P-3
  PERFORM public.issue_3281_experience_venue_area_line_repair();
  PERFORM pg_temp.ok(position(v_new IN pg_get_functiondef(v_sig)) > 0
    AND position(v_old IN pg_get_functiondef(v_sig)) = 0,
    'P-3 the repair puts the area line back');
  PERFORM pg_temp.ok(pg_temp.venue_text(v_event) = 'Lagos, NG',
    'P-3 the repair also rewrites the experience published without it, got ' || COALESCE(pg_temp.venue_text(v_event), 'NULL'));
  v_event := pg_temp.draft('After the repair');
  v_res := pg_temp.publish(v_event, 'After the repair');
  PERFORM pg_temp.ok(v_res IS NULL AND pg_temp.venue_text(v_event) = 'Lagos, NG',
    'P-3 a hidden-address draft publishes with only the area line, got '
      || COALESCE(v_res, COALESCE(pg_temp.venue_text(v_event), 'NULL')));
  PERFORM pg_temp.ok((SELECT proacl::text FROM pg_proc WHERE oid = v_sig) IS NOT DISTINCT FROM v_acl
    AND (SELECT prosecdef FROM pg_proc WHERE oid = v_sig),
    'P-3 the writer keeps its grants and SECURITY DEFINER');

  -- P-4: a draft that holds the street.
  v_event := pg_temp.draft('A draft with a street');
  UPDATE public.events
     SET theme = jsonb_set(theme, '{experience_meta,venue_text}', to_jsonb('1 First Street, Ikeja, Lagos'::text), true)
   WHERE id = v_event;
  PERFORM pg_temp.ok((SELECT status FROM public.events WHERE id = v_event) = 'draft'
    AND pg_temp.venue_text(v_event) LIKE '1 First Street%',
    'P-4 fixture: a draft holds the street');
  PERFORM public.issue_3281_experience_venue_area_line_repair();
  PERFORM pg_temp.ok(pg_temp.venue_text(v_event) = 'Lagos, NG',
    'P-4 a hidden-address draft is rewritten to the area line, got ' || COALESCE(pg_temp.venue_text(v_event), 'NULL'));
  PERFORM pg_temp.ok(public.issue_3281_experience_venue_area_line_repair() = 0,
    'P-4 a second run changes nothing');

  -- P-5
  EXECUTE replace(pg_get_functiondef(v_sig), v_new, v_old || ' ');
  v_res := pg_temp.raised('SELECT public.issue_3281_experience_venue_area_line_repair()');
  PERFORM pg_temp.ok(v_res LIKE 'issue #3281 experience venue drift:%',
    'P-5 an unknown body is refused, got ' || COALESCE(v_res, 'repaired'));
  PERFORM pg_temp.ok(
    NOT has_function_privilege('anon', 'public.issue_3281_experience_venue_area_line_repair()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_3281_experience_venue_area_line_repair()', 'EXECUTE')
    AND NOT (SELECT prosecdef FROM pg_proc
              WHERE oid = 'public.issue_3281_experience_venue_area_line_repair()'::regprocedure),
    'P-5 app clients cannot call the repair, and it runs as its caller');
END;
$test$;

ROLLBACK;
