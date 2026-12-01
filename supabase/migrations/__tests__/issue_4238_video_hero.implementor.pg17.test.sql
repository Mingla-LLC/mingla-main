-- MINGLA-INVARIANT: I-4238-ONE-VIDEO-HERO-RULE | issue #4238 | videoHeroOk (formsContract.ts) and the SQL forms_video_hero_ok accept and refuse exactly the same video heroes on every shared contract vector, so a hero the builder saves is a hero publish accepts.
-- #4238 video hero (20281220104238_issue_4238_video_hero.sql), against the replayed schema.
--
-- VH-S1  forms_validate_definition accepts a video hero and refuses a bad one (bad_video_hero, last)
-- VH-S2  publishing a video hero needs live library items of the right kind and size (the trigger)
-- VH-S3  the public projection carries the LIVE hero only, never a draft, never private settings
-- VH-S4  the video funnel events are accepted; unknown names are refused
-- VH-S5  a library file a form uses is protected (site_media_uses / in_use)
-- VH-S6  admin_form_video_report joins a visit to its send and booked call; the no-video half; staff only
--
-- Demo brand: Harmattan Club. FAILS-ON-REVERT: dropping the trigger fails VH-S2; dropping the form
-- branches of site_media_uses fails VH-S5; joining on anything but the form key fails VH-S6.
\set ON_ERROR_STOP on
BEGIN;
-- The baseline replay's auth.users stub has no email_confirmed_at, which the team-role check
-- (admin_team_caller_email, #3802) reads for a signed-in non-admin. Added inside this rolled-back
-- transaction only, so the outsider check exercises the real refusal.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

CREATE OR REPLACE FUNCTION pg_temp.v_assert(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $a$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4238 video hero FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END
$a$;

CREATE OR REPLACE FUNCTION pg_temp.v_state(p_sql text)
RETURNS text LANGUAGE plpgsql AS $a$
DECLARE
  v_detail text;
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
  RETURN SQLSTATE || ' ' || SQLERRM || ' ' || COALESCE(v_detail, '');
END
$a$;

DO $t$
DECLARE
  v_admin constant uuid := '42380000-0000-4000-a000-000000000001';
  v_full  constant uuid := '42380000-0000-4000-b000-000000000001';
  v_loop  constant uuid := '42380000-0000-4000-b000-000000000002';
  v_big   constant uuid := '42380000-0000-4000-b000-000000000003';
  v_pic   constant uuid := '42380000-0000-4000-b000-000000000004';
  v_old   constant uuid := '42380000-0000-4000-b000-000000000005';
  v_form  uuid := gen_random_uuid();
  v_ver   uuid;
  v_base  jsonb;
  v_def   jsonb;
  v       jsonb;
  v_state text;
  k_watch uuid := gen_random_uuid();
  k_none  uuid := gen_random_uuid();
  k_saw   uuid := gen_random_uuid();
  v_sub   uuid;
  v_outsider uuid;
BEGIN
  -- Media library items (rows only: register normally checks storage, the trigger reads the rows).
  INSERT INTO public.site_media (id, kind, bucket, path, thumb_path, bytes, thumb_bytes, width, height, duration_seconds, alt, uploaded_by) VALUES
    (v_full, 'video', 'site-video', 'library/' || v_full || '.mp4', 'library/' || v_full || '_poster.jpg', 7800000, 90000, 1280, 720, 40.4, 'Harmattan Club explainer', v_admin),
    (v_loop, 'video', 'site-video', 'library/' || v_loop || '.mp4', 'library/' || v_loop || '_poster.jpg', 420000, 30000, 1280, 720, 6, 'Harmattan Club loop', v_admin),
    (v_big,  'video', 'site-video', 'library/' || v_big  || '.mp4', 'library/' || v_big  || '_poster.jpg', 14000000, 90000, 1920, 1080, 40, 'Too big', v_admin),
    (v_pic,  'image', 'site-media', 'library/' || v_pic  || '.jpg', 'library/' || v_pic  || '_thumb.jpg', 300000, 20000, 1600, 1000, NULL, 'Harmattan Club room', v_admin),
    (v_old,  'video', 'site-video', 'library/' || v_old  || '.mp4', 'library/' || v_old  || '_poster.jpg', 500000, 30000, 1280, 720, 8, 'Archived clip', v_admin);
  UPDATE public.site_media SET archived_at = now() WHERE id = v_old;

  v_base := jsonb_build_object('v', 1, 'audience', 'host',
    'fields', jsonb_build_array(
      jsonb_build_object('key', 'name', 'type', 'name', 'label', 'Your name', 'required', true),
      jsonb_build_object('key', 'email', 'type', 'email', 'label', 'Work email', 'required', true),
      jsonb_build_object('key', 'phone', 'type', 'phone', 'label', 'Phone', 'required', true)),
    'ads', jsonb_build_object('lead_on', true, 'goal', 'call_booked'),
    'routing', jsonb_build_object('card', jsonb_build_object('on', false)),
    'own_page', jsonb_build_object('on', true, 'slug', 'harmattan-video-demo'),
    'after_submit', jsonb_build_object('action', 'thank_you'));
  v_def := v_base || jsonb_build_object('design', jsonb_build_object('layout', 'page', 'hero', jsonb_build_object(
    'kind', 'video', 'video', 'm:' || v_full, 'preview', 'm:' || v_loop, 'poster', NULL, 'duration_s', 40.4,
    'title', 'Mingla for restaurants', 'cta', 'Book a free demo', 'show_to', 'half',
    'captions', E'WEBVTT\n\n00:00.000 --> 00:02.000\nThursday is quiet.\n')));

  -- ── VH-S1 the contract ──
  PERFORM pg_temp.v_assert((public.forms_validate_definition(v_def)->>'ok')::boolean, 'VH-S1 a full video hero is valid');
  PERFORM pg_temp.v_assert((public.forms_validate_definition(v_base || '{"design":{"hero":{"kind":"video"}}}')->>'ok')::boolean,
    'VH-S1 a draft video hero without its video yet is valid');
  v := public.forms_validate_definition(v_base || '{"design":{"hero":{"kind":"video","autoplay":true}}}');
  PERFORM pg_temp.v_assert(v->'errors' = '[{"path":"design.hero","code":"bad_video_hero"}]'::jsonb, 'VH-S1 an unknown hero key is refused');
  PERFORM pg_temp.v_assert(NOT public.forms_video_hero_ok('{"video":"https://example.org/a.mp4"}'), 'VH-S1 a URL is not a library ref');
  PERFORM pg_temp.v_assert(NOT public.forms_video_hero_ok('{"title":"<b>x</b>"}'), 'VH-S1 markup in the title is refused');
  PERFORM pg_temp.v_assert(NOT public.forms_video_hero_ok('{"captions":"1\n00:00:00,000"}'), 'VH-S1 captions must be WebVTT');
  PERFORM pg_temp.v_assert(NOT public.forms_video_hero_ok('{"duration_s":61}'), 'VH-S1 longer than the 60 s library limit is refused');

  -- ── VH-S2 the publish check ──
  INSERT INTO public.forms (id, key, name, audience, status, draft, created_by, updated_by)
  VALUES (v_form, 'harmattan-video-demo', 'Harmattan Club demo', 'host', 'draft', v_def, v_admin, v_admin);
  v_state := pg_temp.v_state(format($$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
    VALUES (%L, 1, %L, repeat('a', 64), %L)$$, v_form, v_base || '{"design":{"hero":{"kind":"video"}}}', v_admin));
  PERFORM pg_temp.v_assert(v_state LIKE '22023 publish_check_failed%video_hero_missing%', 'VH-S2 a video hero with no video cannot go live: ' || v_state);
  v_state := pg_temp.v_state(format($$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
    VALUES (%L, 1, %L, repeat('a', 64), %L)$$, v_form, jsonb_set(v_def, '{design,hero,video}', to_jsonb('m:' || v_big)), v_admin));
  PERFORM pg_temp.v_assert(v_state LIKE '%video_hero_too_big%', 'VH-S2 a full video over 10 MB is refused');
  v_state := pg_temp.v_state(format($$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
    VALUES (%L, 1, %L, repeat('a', 64), %L)$$, v_form, jsonb_set(v_def, '{design,hero,preview}', to_jsonb('m:' || v_old)), v_admin));
  PERFORM pg_temp.v_assert(v_state LIKE '%"code": "video_hero_media", "path": "design.hero.preview"%', 'VH-S2 an archived preview loop is refused');
  v_state := pg_temp.v_state(format($$INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
    VALUES (%L, 1, %L, repeat('a', 64), %L)$$, v_form, jsonb_set(v_def, '{design,hero,poster}', to_jsonb('m:' || v_loop)), v_admin));
  PERFORM pg_temp.v_assert(v_state LIKE '%"code": "video_hero_media", "path": "design.hero.poster"%', 'VH-S2 a poster must be a photo');
  PERFORM pg_temp.v_assert(jsonb_array_length(public.forms_video_hero_publish_errors(v_base)) = 0, 'VH-S2 a form with no hero is never checked');
  INSERT INTO public.form_versions (form_id, version, definition, definition_sha256, published_by)
  VALUES (v_form, 1, jsonb_set(v_def, '{design,hero,poster}', to_jsonb('m:' || v_pic)), repeat('a', 64), v_admin) RETURNING id INTO v_ver;
  UPDATE public.forms SET status = 'live', live_version_id = v_ver WHERE id = v_form;
  PERFORM pg_temp.v_assert(true, 'VH-S2 a valid video hero publishes');

  -- ── VH-S3 the public projection ──
  UPDATE public.forms SET draft = jsonb_set(v_def, '{design,hero,title}', '"Draft title"') WHERE id = v_form;
  v := public.site_public_forms()->(v_form::text);
  PERFORM pg_temp.v_assert(v->'design'->'hero'->>'title' = 'Mingla for restaurants', 'VH-S3 the live hero is public, the draft is not');
  PERFORM pg_temp.v_assert(v->'design'->'hero'->>'poster' = 'm:' || v_pic AND v->'design'->'hero'->>'show_to' = 'half', 'VH-S3 the hero settings the page needs');
  PERFORM pg_temp.v_assert(NOT (v ? 'routing') AND NOT (v ? 'draft'), 'VH-S3 no private settings in the public form');

  -- ── VH-S4 funnel events ──
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_assigned', 'visit_id', k_watch,
    'placement', 'form_page', 'page_path', '/apply/harmattan-video-demo', 'props', '{"arm":"video","split":"half"}'::jsonb));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_preview_seen', 'visit_id', k_watch, 'placement', 'form_page'));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_play', 'visit_id', k_watch, 'placement', 'form_page'));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_progress_75', 'visit_id', k_watch, 'placement', 'form_page'));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_cta_click', 'visit_id', k_watch, 'placement', 'form_page'));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_assigned', 'visit_id', k_saw,
    'placement', 'form_page', 'props', '{"arm":"video","split":"half"}'::jsonb));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_preview_seen', 'visit_id', k_saw, 'placement', 'form_page'));
  PERFORM public.forms_track_event(jsonb_build_object('form_id', v_form, 'event', 'video_assigned', 'visit_id', k_none,
    'placement', 'form_page', 'props', '{"arm":"none","split":"half"}'::jsonb));
  PERFORM pg_temp.v_assert((SELECT count(*) FROM public.form_funnel_events WHERE form_id = v_form) = 8, 'VH-S4 the video events are stored');
  v_state := pg_temp.v_state(format($$INSERT INTO public.form_funnel_events (form_id, event, visit_id, page_path, placement)
    VALUES (%L, 'video_progress_90', gen_random_uuid(), '/', 'form_page')$$, v_form));
  PERFORM pg_temp.v_assert(v_state LIKE '23514%', 'VH-S4 an unknown event name is refused');

  -- ── VH-S5 the library protects files a form uses ──
  PERFORM pg_temp.v_assert(public.site_media_uses(v_full) @> '[{"where":"live","page_key":"form \"Harmattan Club demo\""}]'::jsonb,
    'VH-S5 the live form is listed as a use of its video');
  PERFORM pg_temp.v_assert((public.site_media_json((SELECT m FROM public.site_media m WHERE m.id = v_pic))->>'in_use')::boolean,
    'VH-S5 the poster photo of a live form is in use (archive refuses)');
  PERFORM pg_temp.v_assert(jsonb_array_length(public.site_media_uses(v_big)) = 0, 'VH-S5 an unused file is free');

  -- ── VH-S6 the report: the visit key is the form submit key ──
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed)
  VALUES (v_form, v_ver, 'host', k_watch, 'ops@harmattan-club.example', '{}'::jsonb, '/apply/harmattan-video-demo', 'form_page', false)
  RETURNING id INTO v_sub;
  INSERT INTO public.form_submissions (form_id, form_version_id, lead_label, idempotency_key, email, answers, page_path, placement, ads_allowed)
  VALUES (v_form, v_ver, 'host', k_none, 'hello@lantern-room.example', '{}'::jsonb, '/apply/harmattan-video-demo', 'form_page', false);
  INSERT INTO public.book_call_leads (booking_key, name, email, venue, icp, social_platform, social_handle, social_url, call_at, source, form_submission_id)
  VALUES ('gcal:vh4238', 'Harmattan Club', 'ops@harmattan-club.example', 'Harmattan Club', 'restaurants', 'instagram', '@harmattanclub',
          'https://instagram.com/harmattanclub', now() + interval '2 days', 'host_demo_form', v_sub);

  INSERT INTO auth.users(id, email) VALUES (v_admin, 'vh4238-admin@mingla-fixture.org');
  INSERT INTO public.admin_users(email, role, status) VALUES ('vh4238-admin@mingla-fixture.org', 'admin', 'active')
  ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'email', 'vh4238-admin@mingla-fixture.org')::text, true);
  v := public.admin_form_video_report(v_form, NULL, NULL);
  PERFORM pg_temp.v_assert((v->'rows'->0) @> '{"key":"saw","people":2,"sent":1,"booked":1}'::jsonb, 'VH-S6 saw the card: 2 people, 1 sent, 1 booked: ' || (v->'rows'->0)::text);
  PERFORM pg_temp.v_assert((v->'rows'->1) @> '{"key":"played","people":1,"sent":1,"booked":1}'::jsonb, 'VH-S6 pressed play joins to the send and the call');
  PERFORM pg_temp.v_assert((v->'rows'->2) @> '{"key":"watched_75","people":1,"sent":1}'::jsonb, 'VH-S6 watched 75%');
  PERFORM pg_temp.v_assert((v->'rows'->3) @> '{"key":"no_video","people":1,"sent":1,"booked":0}'::jsonb, 'VH-S6 the no-video half');
  PERFORM pg_temp.v_assert((v->>'split')::boolean AND (v->'video_half'->>'people')::int = 2, 'VH-S6 the split test halves');
  PERFORM pg_temp.v_assert((v->'depth'->>'played')::int = 1 AND (v->'depth'->>'p75')::int = 1 AND (v->'depth'->>'cta')::int = 1, 'VH-S6 watch depth');
  PERFORM pg_temp.v_assert(v->'missing' = '["showed_up","paying_host"]'::jsonb, 'VH-S6 the report names what it cannot join yet');
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  -- A signed-in person with no staff seat: one id for both claim forms, and no email claim.
  v_outsider := gen_random_uuid();
  PERFORM set_config('request.jwt.claim.sub', v_outsider::text, true);
  PERFORM set_config('request.jwt.claim.email', '', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  v_state := pg_temp.v_state(format($$SELECT public.admin_form_video_report(%L, NULL, NULL)$$, v_form));
  PERFORM pg_temp.v_assert(v_state LIKE '42501%',
    format('VH-S6 a non-staff user is refused (got %s)', v_state));
  RESET ROLE;
  PERFORM pg_temp.v_assert(NOT has_function_privilege('anon', 'public.admin_form_video_report(uuid,timestamptz,timestamptz)', 'EXECUTE'), 'VH-S6 anon cannot read the report');
END
$t$;

ROLLBACK;
