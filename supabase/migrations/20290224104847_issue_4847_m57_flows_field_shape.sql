-- #4847 M57: Flows build stage S9. ONE shape for About you's fields (spec "Flows", S4 and S3 hand-over found by S6).
--
-- Admin keeps each About you field as an object { key, required, label? } with key in whatsapp, email, name, business, city,
-- social (the shape the server already kept and the website already read for whatsapp, email, name, business, social).
-- This replaces flows_public_definition (copied from M56) so that, in the public projection the website reads:
--   1. city is kept (the builder offers City; before this it was dropped), and
--   2. a draft saved in the older builder's shape (plain keys "name", "email", ... and "brand") is read as the same fields:
--      a plain key is the field with its default required (WhatsApp, email and name on; the rest off), "brand" is business,
--      the first of a repeated key wins and any other key is dropped.
-- Nothing else in the projection changes. No table, no grant, no setting; the function keeps its M54 grants (service_role only).
BEGIN;

-- Copied from 20290223104847_issue_4847_m56_flows_migrate_forms.sql; #4847 M57: About you's fields in one shape (city kept, legacy plain keys and brand read).
CREATE OR REPLACE FUNCTION public.flows_public_definition(p_def jsonb, p_audience text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'schema', 'flow/1',
    'steps', COALESCE((SELECT jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('id', s->>'id', 'type', s->>'type', 'next', s->'next', 'title', s->'title', 'lead', s->'lead'))
      || CASE s->>'type'
        WHEN 'details' THEN jsonb_strip_nulls(jsonb_build_object(
          'send', s->'send', 'prefill', s->'prefill', 'save_as_they_type', s->'save_as_they_type',
          'form_fields', CASE WHEN jsonb_typeof(s->'form_fields') = 'array' THEN
                           public.site_public_form(jsonb_build_object('v', 1, 'audience', p_audience, 'fields', s->'form_fields'))->'fields' END,
          'fields', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', n.k, 'label', n.label, 'required', n.req)) ORDER BY n.o)
                       FROM (SELECT DISTINCT ON (r.k) r.k, r.label, r.req, r.o
                               FROM (SELECT CASE WHEN raw.k0 = 'brand' THEN 'business' ELSE raw.k0 END AS k,
                                            CASE WHEN jsonb_typeof(t.fl) = 'object' THEN t.fl->'label' END AS label,
                                            CASE WHEN jsonb_typeof(t.fl) = 'object' THEN t.fl->'required'
                                                 ELSE to_jsonb(raw.k0 IN ('whatsapp','email','name')) END AS req,
                                            t.o
                                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'fields') = 'array' THEN s->'fields' ELSE '[]'::jsonb END)
                                              WITH ORDINALITY AS t(fl, o),
                                            LATERAL (SELECT CASE jsonb_typeof(t.fl) WHEN 'string' THEN t.fl #>> '{}' WHEN 'object' THEN t.fl->>'key' END AS k0) raw) r
                              WHERE r.k IN ('whatsapp','email','name','business','city','social')
                              ORDER BY r.k, r.o) n)))
        WHEN 'questions' THEN CASE WHEN s->>'mode' = 'graded' THEN jsonb_strip_nulls(jsonb_build_object(
            'mode', 'graded', 'question_set_id', s->'question_set_id', 'question_set_version', s->'question_set_version',
            'one_per_screen', s->'one_per_screen',
            'questions', public.flows_public_questions(s->>'question_set_id', s->>'question_set_version'),
            'icp', (SELECT r.icp FROM public.grading_rubrics r WHERE r.id::text = s->>'question_set_id'),
            'books_as', (SELECT i.books_as FROM public.grading_rubrics r JOIN public.crm_icps i ON i.pipeline = r.pipeline AND i.id = r.icp
                          WHERE r.id::text = s->>'question_set_id')))
          ELSE jsonb_build_object('mode', 'plain', 'questions', COALESCE((
            SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', q->>'key', 'wording', COALESCE(q->'wording', q->'label'),
                     'type', q->'type', 'required', q->'required',
                     'answers', (SELECT jsonb_agg(jsonb_build_object('key', a->>'key', 'label', a->>'label'))
                                   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(q->'answers') = 'array' THEN q->'answers' ELSE '[]'::jsonb END) a))))
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'questions') = 'array' THEN s->'questions' ELSE '[]'::jsonb END) q), '[]'::jsonb)) END
        WHEN 'booking' THEN jsonb_strip_nulls(jsonb_build_object(
          'calendar_key', s->'calendar_key', 'setup_label', s->'setup_label', 'books_as', s->'books_as',
          'watch', CASE WHEN jsonb_typeof(s->'watch') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                     'src', s->'watch'->'src', 'poster', s->'watch'->'poster', 'caption', s->'watch'->'caption')) END))
        WHEN 'page' THEN jsonb_build_object('blocks', COALESCE((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('type', b->>'type', 'text', b->'text', 'em', b->'em', 'items', b->'items',
                   'src', b->'src', 'poster', b->'poster', 'caption', b->'caption', 'label', b->'label',
                   'to', CASE WHEN jsonb_typeof(b->'to') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                           'next', b->'to'->'next', 'link', b->'to'->'link', 'handoff', b->'to'->'handoff')) END)))
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'blocks') = 'array' THEN s->'blocks' ELSE '[]'::jsonb END) b
           WHERE b->>'type' IN ('heading','text','video','list','button')), '[]'::jsonb))
        WHEN 'handoff' THEN jsonb_strip_nulls(jsonb_build_object('target', s->'target', 'label', s->'label', 'link', s->'link'))
        ELSE '{}'::jsonb END                                       -- route: its id and type only (Route runs on the server)
      ORDER BY o) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_def->'steps') = 'array' THEN p_def->'steps' ELSE '[]'::jsonb END)
                       WITH ORDINALITY t(s, o)), '[]'::jsonb),
    'design', CASE WHEN jsonb_typeof(p_def->'design') = 'object' THEN p_def->'design' ELSE '{}'::jsonb END,
    'entry_points', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', e->>'id', 'kind', e->>'kind', 'slug', e->'slug',
                      'version', CASE WHEN jsonb_typeof(e->'version') = 'object' THEN jsonb_strip_nulls(jsonb_build_object(
                         'head', e->'version'->'head', 'em', e->'version'->'em', 'photo_url', e->'version'->'photo_url',
                         'reasons', e->'version'->'reasons', 'lead', e->'version'->'lead')) END)))
                      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_def->'entry_points') = 'array' THEN p_def->'entry_points' ELSE '[]'::jsonb END) e),
                    '[]'::jsonb),
    'tracking', '{}'::jsonb,
    'audience', p_audience)
$$;

COMMIT;
