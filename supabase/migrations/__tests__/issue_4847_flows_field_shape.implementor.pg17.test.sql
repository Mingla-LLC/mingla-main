-- MINGLA-INVARIANT: I-4847-FLOWS-ABOUT-YOU-ONE-SHAPE | issue #4847 | About you's fields reach the public projection as objects { key, required, label? } with key in whatsapp, email, name, business, city, social; the older plain-key shape and "brand" read as the same fields; nothing else is added.
-- issue #4847 M57 (20290130104847_issue_4847_m57_flows_field_shape.sql), Flows build stage S9. Run after the full chain on PostgreSQL 17.
--
--   F-1  the builder's objects: all six keys reach the projection, in order, each with its own required and label
--   F-2  an older draft (plain keys, "brand") reads as the same fields with their default required
--   F-3  unknown keys are dropped and the first of a repeated key wins (brand then business is one business)
--   F-4  the rest of the step and the other step types project as before (send, prefill, a page step)
--   F-5  no fields at all: the step projects without fields (the page uses its own defaults)
--
-- FAILS-ON-REVERT: on the chain without M57 city is dropped (F-1) and plain keys vanish (F-2).
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE m57_results (seq serial, label text, ok boolean, detail text);
GRANT ALL ON m57_results TO PUBLIC;
GRANT ALL ON SEQUENCE m57_results_seq_seq TO PUBLIC;
CREATE FUNCTION pg_temp.chk(p_label text, p_got text, p_want text) RETURNS void LANGUAGE sql AS $fn$
  INSERT INTO m57_results (label, ok, detail) VALUES (p_label, p_got IS NOT DISTINCT FROM p_want, format('got %s, want %s', p_got, p_want))
$fn$;
GRANT EXECUTE ON FUNCTION pg_temp.chk(text, text, text) TO PUBLIC;
CREATE FUNCTION pg_temp.fields(p_fields jsonb) RETURNS text LANGUAGE sql AS $fn$
  SELECT (public.flows_public_definition(
    jsonb_build_object('steps', jsonb_build_array(jsonb_build_object('id', 'about_you', 'type', 'details', 'fields', p_fields))), 'host')
    -> 'steps' -> 0 -> 'fields')::text
$fn$;

DO $t$
BEGIN
  PERFORM pg_temp.chk('F-1 objects: all six keys, in order, with required and label',
    pg_temp.fields('[{"key":"whatsapp","required":true},{"key":"email","required":true},{"key":"name","required":true},
                     {"key":"business","required":false,"label":"Venue"},{"key":"city","required":false},{"key":"social","required":false}]'::jsonb),
    '[{"key": "whatsapp", "required": true}, {"key": "email", "required": true}, {"key": "name", "required": true}, {"key": "business", "label": "Venue", "required": false}, {"key": "city", "required": false}, {"key": "social", "required": false}]');

  PERFORM pg_temp.chk('F-2 an older draft: plain keys and brand read as the same fields',
    pg_temp.fields('["name","whatsapp","email","city","brand","social"]'::jsonb),
    '[{"key": "name", "required": true}, {"key": "whatsapp", "required": true}, {"key": "email", "required": true}, {"key": "city", "required": false}, {"key": "business", "required": false}, {"key": "social", "required": false}]');

  PERFORM pg_temp.chk('F-3 unknown keys dropped, first of a repeated key wins',
    pg_temp.fields('[{"key":"phone"},"brand",{"key":"business","required":true},"email","email","x"]'::jsonb),
    '[{"key": "business", "required": false}, {"key": "email", "required": true}]');

  PERFORM pg_temp.chk('F-4 send, prefill and a page step project as before',
    (public.flows_public_definition(jsonb_build_object('steps', jsonb_build_array(
       jsonb_build_object('id', 'about_you', 'type', 'details', 'send', 'Send it', 'prefill', true, 'fields', '["email"]'::jsonb, 'next', 'thanks'),
       jsonb_build_object('id', 'thanks', 'type', 'page', 'blocks', jsonb_build_array(jsonb_build_object('type', 'heading', 'text', 'Thanks'))))), 'host')
       #>> '{steps,0}')
    || '|' || (public.flows_public_definition(jsonb_build_object('steps', jsonb_build_array(
       jsonb_build_object('id', 'thanks', 'type', 'page', 'blocks', jsonb_build_array(jsonb_build_object('type', 'heading', 'text', 'Thanks'))))), 'host') #>> '{steps,0,blocks,0,text}'),
    '{"id": "about_you", "next": "thanks", "send": "Send it", "type": "details", "fields": [{"key": "email", "required": true}], "prefill": true}|Thanks');

  PERFORM pg_temp.chk('F-5 no fields: the step projects without fields',
    (public.flows_public_definition(jsonb_build_object('steps', jsonb_build_array(jsonb_build_object('id', 'about_you', 'type', 'details'))), 'host') #> '{steps,0}')::text,
    '{"id": "about_you", "type": "details"}');
END;
$t$;

DO $r$
DECLARE r record; v_fail integer := 0; v_n integer := 0;
BEGIN
  FOR r IN SELECT * FROM m57_results ORDER BY seq LOOP
    v_n := v_n + 1;
    IF NOT r.ok THEN v_fail := v_fail + 1; RAISE WARNING 'FAIL % (%)', r.label, r.detail; END IF;
  END LOOP;
  RAISE WARNING 'RESULT % of % passed', v_n - v_fail, v_n;
  IF v_fail > 0 THEN RAISE EXCEPTION 'issue_4847_flows_field_shape: % failed', v_fail; END IF;
END;
$r$;
ROLLBACK;
