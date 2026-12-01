-- Issue #4238: a video hero on any form's own page (/apply/<slug>), set in the
-- Forms builder (Design › Hero: Photo or Video). Reusable by every form; no
-- page is special.
--
--   1. The contract: design.hero (kind photo|video, media library refs m:<uuid>
--      for the full video, the silent preview loop and an optional poster
--      photo, duration, title, WebVTT captions, the CTA label and the split
--      test "show to all | half") is checked by forms_validate_definition, the
--      SQL mirror of videoHeroOk in _shared/formsContract.ts (parity vectors in
--      issue_4452_forms_core pg17 T-1.9b).
--   2. Publish check: a published version whose hero is a video must name live
--      media library items of the right kind and size (full video at most
--      10 MB; preview loop at most 1 MB and 10 s; poster a photo). Raised as
--      publish_check_failed with the failing codes, like the builder's checks.
--   3. Funnel events: video_assigned, video_preview_seen, video_play,
--      video_progress_25/50/75/100, video_cta_click (forms-submit TRACK_EVENTS).
--      The page sends them with the form's own key as visit_id, so a visit joins
--      to its submission (form_submissions.idempotency_key).
--   4. The media library protects files a form uses: site_media_uses and
--      site_media_json.in_use also look at live form versions and form drafts.
--   5. admin_form_video_report: saw the card / pressed play / watched 75%+ /
--      the no-video half, each with sent the form, booked a call and became a
--      host (the Results "approved" rule). Showed up and paying host have no
--      join to a form visit today; the report says so.
--
-- Storage: the existing #4636 site-video bucket (public, MP4, 50 MB, 60 s,
-- uploads refused at 90 % of 5 GB). No new bucket, secret or paid service and
-- never /render/image (#1643).
--
-- ROLLBACK (manual):
--   DROP FUNCTION IF EXISTS public.admin_form_video_report(uuid, timestamptz, timestamptz);
--   DROP TRIGGER IF EXISTS issue_4238_video_hero_publish_check ON public.form_versions;
--   DROP FUNCTION IF EXISTS public.issue_4238_video_hero_publish_check(), public.forms_video_hero_publish_errors(jsonb);
--   DROP FUNCTION public.forms_validate_definition(jsonb);
--   ALTER FUNCTION public.forms_validate_definition_pre_video(jsonb) RENAME TO forms_validate_definition;
--   DROP FUNCTION IF EXISTS public.forms_video_hero_ok(jsonb);
--   Restore the form_funnel_events event CHECK from 20280712024452_issue_4452_automations.sql (after deleting video_* rows),
--   and site_media_uses / site_media_json from 20281208004636_issue_4636_site_cms.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The contract
-- ---------------------------------------------------------------------------
-- One hero rule (I-4238-ONE-VIDEO-HERO-RULE, declared in the #4238 video hero pg17 suite): videoHeroOk (formsContract.ts) and
-- forms_video_hero_ok agree on every vector (issue_4452_forms_contract_parity + issue_4452_forms_core pg17 T-1.9b).
CREATE FUNCTION public.forms_video_hero_ok(h jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN h IS NULL OR jsonb_typeof(h) = 'null' THEN true
    WHEN jsonb_typeof(h) <> 'object' THEN false
    ELSE
      NOT EXISTS (SELECT 1 FROM jsonb_object_keys(h) k
                   WHERE k NOT IN ('kind','video','preview','poster','duration_s','title','captions','cta','show_to'))
      AND (NOT h ? 'kind' OR (jsonb_typeof(h->'kind') = 'string' AND h->>'kind' IN ('photo','video')))
      AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['video','preview','poster']) r
                       WHERE h ? r AND jsonb_typeof(h->r) <> 'null'
                         AND NOT (jsonb_typeof(h->r) = 'string'
                                  AND h->>r ~ '^m:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      AND (NOT h ? 'duration_s' OR jsonb_typeof(h->'duration_s') = 'null'
           OR (jsonb_typeof(h->'duration_s') = 'number' AND (h->>'duration_s')::numeric > 0
               AND (h->>'duration_s')::numeric <= 60))
      AND NOT EXISTS (SELECT 1 FROM (VALUES ('title', 48), ('cta', 24)) t(k, n)
                       WHERE h ? t.k AND jsonb_typeof(h->t.k) <> 'null'
                         AND NOT (jsonb_typeof(h->t.k) = 'string' AND length(h->>t.k) <= t.n
                                  AND h->>t.k !~ E'[<>\\x01-\\x1F\\x7F]'))
      AND (NOT h ? 'captions' OR jsonb_typeof(h->'captions') = 'null'
           OR (jsonb_typeof(h->'captions') = 'string' AND length(h->>'captions') <= 12000
               AND left(h->>'captions', 6) = 'WEBVTT'
               AND h->>'captions' !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'))
      AND (NOT h ? 'show_to' OR (jsonb_typeof(h->'show_to') = 'string' AND h->>'show_to' IN ('all','half')))
  END
$$;
REVOKE ALL ON FUNCTION public.forms_video_hero_ok(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_video_hero_ok(jsonb) TO authenticated, service_role;

-- Extend the validator without copying its body (the #4640 pattern): whatever
-- forms_validate_definition is current becomes the base and the public name
-- adds the hero rule, pushed last as in the TS contract.
ALTER FUNCTION public.forms_validate_definition(jsonb) RENAME TO forms_validate_definition_pre_video;
CREATE FUNCTION public.forms_validate_definition(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v jsonb := public.forms_validate_definition_pre_video(p);
  v_err jsonb := COALESCE(v->'errors', '[]'::jsonb);
BEGIN
  IF jsonb_typeof(p->'design') = 'object' AND NOT public.forms_video_hero_ok(p->'design'->'hero') THEN
    v_err := v_err || jsonb_build_object('path', 'design.hero', 'code', 'bad_video_hero');
  END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_err) = 0, 'errors', v_err);
END;
$$;
REVOKE ALL ON FUNCTION public.forms_validate_definition(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_validate_definition(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.forms_validate_definition(jsonb) IS
  '#4238 video hero: forms_validate_definition_pre_video plus design.hero (forms_video_hero_ok, the SQL mirror of videoHeroOk).';

-- ---------------------------------------------------------------------------
-- 2. Publish check: the hero's media are live library items of the right kind and size
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.forms_video_hero_publish_errors(p_def jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  h jsonb := p_def->'design'->'hero';
  v_err jsonb := '[]'::jsonb;
  m public.site_media;
BEGIN
  IF jsonb_typeof(p_def->'design') <> 'object' OR jsonb_typeof(h) <> 'object' OR h->>'kind' IS DISTINCT FROM 'video' THEN
    RETURN v_err;
  END IF;
  IF COALESCE(h->>'video', '') = '' THEN
    RETURN jsonb_build_array(jsonb_build_object('path', 'design.hero.video', 'code', 'video_hero_missing'));
  END IF;
  SELECT * INTO m FROM public.site_media WHERE id::text = substr(h->>'video', 3);
  IF NOT FOUND OR m.kind <> 'video' OR m.archived_at IS NOT NULL THEN
    v_err := v_err || jsonb_build_object('path', 'design.hero.video', 'code', 'video_hero_media');
  ELSIF m.bytes > 10485760 THEN
    v_err := v_err || jsonb_build_object('path', 'design.hero.video', 'code', 'video_hero_too_big');
  END IF;
  IF COALESCE(h->>'preview', '') <> '' THEN
    SELECT * INTO m FROM public.site_media WHERE id::text = substr(h->>'preview', 3);
    IF NOT FOUND OR m.kind <> 'video' OR m.archived_at IS NOT NULL THEN
      v_err := v_err || jsonb_build_object('path', 'design.hero.preview', 'code', 'video_hero_media');
    ELSIF m.bytes > 1048576 OR m.duration_seconds > 10 THEN
      v_err := v_err || jsonb_build_object('path', 'design.hero.preview', 'code', 'video_hero_preview_too_big');
    END IF;
  END IF;
  IF COALESCE(h->>'poster', '') <> '' THEN
    SELECT * INTO m FROM public.site_media WHERE id::text = substr(h->>'poster', 3);
    IF NOT FOUND OR m.kind <> 'image' OR m.archived_at IS NOT NULL THEN
      v_err := v_err || jsonb_build_object('path', 'design.hero.poster', 'code', 'video_hero_media');
    END IF;
  END IF;
  RETURN v_err;
END;
$fn$;
REVOKE ALL ON FUNCTION public.forms_video_hero_publish_errors(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forms_video_hero_publish_errors(jsonb) TO authenticated, service_role;

-- A trigger, so admin_form_publish stays as it is: every new published version is checked.
CREATE FUNCTION public.issue_4238_video_hero_publish_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_err jsonb := public.forms_video_hero_publish_errors(NEW.definition);
BEGIN
  IF jsonb_array_length(v_err) > 0 THEN
    RAISE EXCEPTION 'publish_check_failed' USING ERRCODE = '22023', DETAIL = v_err::text;
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4238_video_hero_publish_check() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER issue_4238_video_hero_publish_check BEFORE INSERT ON public.form_versions
  FOR EACH ROW EXECUTE FUNCTION public.issue_4238_video_hero_publish_check();

-- ---------------------------------------------------------------------------
-- 3. Funnel events
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_funnel_events DROP CONSTRAINT form_funnel_events_event_check;
ALTER TABLE public.form_funnel_events ADD CONSTRAINT form_funnel_events_event_check CHECK (event IN (
  'popup_shown','form_viewed','form_started','form_step','form_error','popup_closed','success_viewed','next_step',
  'video_assigned','video_preview_seen','video_play','video_progress_25','video_progress_50','video_progress_75',
  'video_progress_100','video_cta_click'));
CREATE INDEX IF NOT EXISTS form_funnel_events_video_idx ON public.form_funnel_events (form_id, created_at)
  WHERE event LIKE 'video\_%';

-- ---------------------------------------------------------------------------
-- 4. Library files a form uses are protected (#4636 functions, re-emitted)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_media_uses(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(DISTINCT u.place), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('page_key', l.page_key, 'where', 'live') AS place
      FROM public.site_page_live l JOIN public.site_page_versions v ON v.id = l.version_id
     WHERE strpos(v.content::text, '"m:' || p_id || '"') > 0
    UNION ALL
    SELECT jsonb_build_object('page_key', d.page_key, 'where', 'draft')
      FROM public.site_page_drafts d WHERE strpos(d.content::text, '"m:' || p_id || '"') > 0
    UNION ALL
    SELECT jsonb_build_object('page_key', c.page_key, 'where', 'share')
      FROM public.site_custom_pages c WHERE c.share_media_id = p_id
    UNION ALL
    -- #4238: a form's live version and its draft (the video hero).
    SELECT jsonb_build_object('page_key', 'form "' || f.name || '"', 'where', 'live')
      FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
     WHERE f.status = 'live' AND strpos(v.definition::text, '"m:' || p_id || '"') > 0
    UNION ALL
    SELECT jsonb_build_object('page_key', 'form "' || f.name || '"', 'where', 'draft')
      FROM public.forms f WHERE f.status <> 'archived' AND strpos(f.draft::text, '"m:' || p_id || '"') > 0) u
$$;

CREATE OR REPLACE FUNCTION public.site_media_json(m public.site_media) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object('id', m.id, 'ref', 'm:' || m.id, 'kind', m.kind, 'bucket', m.bucket, 'path', m.path,
    'thumb_path', m.thumb_path, 'bytes', m.bytes + m.thumb_bytes, 'width', m.width, 'height', m.height,
    'duration_seconds', m.duration_seconds, 'alt', m.alt, 'uploaded_by_name', public.forms_staff_name(m.uploaded_by),
    'created_at', m.created_at, 'archived_at', m.archived_at,
    'in_use', EXISTS (SELECT 1 FROM public.site_page_live l JOIN public.site_page_versions v ON v.id = l.version_id
                       WHERE strpos(v.content::text, '"m:' || m.id || '"') > 0)
              OR EXISTS (SELECT 1 FROM public.site_custom_pages c WHERE c.share_media_id = m.id AND c.status = 'live')
              -- #4238: a live form's video hero.
              OR EXISTS (SELECT 1 FROM public.forms f JOIN public.form_versions v ON v.id = f.live_version_id
                          WHERE f.status = 'live' AND strpos(v.definition::text, '"m:' || m.id || '"') > 0))
$$;

-- ---------------------------------------------------------------------------
-- 5. The form report's Video section
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.admin_form_video_report(p_form_id uuid, p_from timestamptz, p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_from timestamptz := COALESCE(p_from, '-infinity'::timestamptz);
  v_to timestamptz := COALESCE(p_to, 'infinity'::timestamptz);
BEGIN
  IF NOT public.forms_can_view() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id) THEN
    RAISE EXCEPTION 'form_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN (
    WITH ev AS (
      SELECT e.visit_id, e.event, e.props FROM public.form_funnel_events e
       WHERE e.form_id = p_form_id AND e.event LIKE 'video\_%' AND e.created_at >= v_from AND e.created_at < v_to
    ), visits AS (
      SELECT e.visit_id,
             bool_or(e.event = 'video_assigned' AND e.props->>'arm' = 'none') AS arm_none,
             bool_or(e.event = 'video_assigned' AND e.props->>'arm' = 'video') AS arm_video,
             bool_or(e.event = 'video_assigned' AND e.props->>'split' = 'half') AS split_half,
             bool_or(e.event = 'video_preview_seen') AS saw,
             bool_or(e.event = 'video_play') AS played,
             bool_or(e.event = 'video_progress_25') AS p25,
             bool_or(e.event = 'video_progress_50') AS p50,
             bool_or(e.event IN ('video_progress_75', 'video_progress_100')) AS p75,
             bool_or(e.event = 'video_progress_100') AS p100,
             bool_or(e.event = 'video_cta_click') AS cta
        FROM ev e GROUP BY e.visit_id
    ), sub AS (
      -- The page sends video events with the form's own key as the visit id.
      SELECT v.visit_id, s.id, s.email, s.created_at, s.crm_record_id
        FROM visits v
        JOIN LATERAL (
          SELECT s.* FROM public.form_submissions s
           WHERE s.form_id = p_form_id AND NOT s.is_test
             AND (s.idempotency_key = v.visit_id
                  OR s.id = (SELECT k.submission_id FROM public.form_submission_keys k WHERE k.idempotency_key = v.visit_id))
           ORDER BY s.created_at LIMIT 1) s ON true
    ), booked AS (
      SELECT DISTINCT s.visit_id FROM sub s JOIN public.book_call_leads k
        ON k.form_submission_id = s.id
        OR (lower(btrim(k.email)) = s.email AND k.created_at >= s.created_at AND k.created_at < s.created_at + interval '30 days')
    ), host AS (
      SELECT DISTINCT s.visit_id FROM sub s JOIN public.crm_records r ON r.id = s.crm_record_id
       WHERE r.pipeline = 'hosts' AND r.stage IN ('onboarded', 'live')
    ), tally AS (
      SELECT x.key, x.ord,
             count(v.visit_id) AS people,
             count(s.visit_id) AS sent,
             count(b.visit_id) AS booked,
             count(h.visit_id) AS became_host
        FROM (VALUES ('saw', 1), ('played', 2), ('watched_75', 3), ('no_video', 4)) x(key, ord)
        LEFT JOIN visits v ON CASE x.key WHEN 'saw' THEN v.saw WHEN 'played' THEN v.played
                                         WHEN 'watched_75' THEN v.p75 ELSE v.arm_none END
        LEFT JOIN sub s ON s.visit_id = v.visit_id
        LEFT JOIN booked b ON b.visit_id = v.visit_id
        LEFT JOIN host h ON h.visit_id = v.visit_id
       GROUP BY x.key, x.ord
    )
    SELECT jsonb_build_object(
      'rows', (SELECT jsonb_agg(jsonb_build_object('key', r.key, 'people', r.people, 'sent', r.sent,
                 'booked', r.booked, 'became_host', r.became_host) ORDER BY r.ord) FROM tally r),
      'video_half', (SELECT jsonb_build_object('people', count(*), 'sent', count(s.visit_id), 'booked', count(b.visit_id),
                       'became_host', count(h.visit_id))
                       FROM visits v LEFT JOIN sub s ON s.visit_id = v.visit_id
                       LEFT JOIN booked b ON b.visit_id = v.visit_id LEFT JOIN host h ON h.visit_id = v.visit_id
                      WHERE v.arm_video AND v.split_half),
      'depth', (SELECT jsonb_build_object('played', count(*) FILTER (WHERE played), 'p25', count(*) FILTER (WHERE p25),
                  'p50', count(*) FILTER (WHERE p50), 'p75', count(*) FILTER (WHERE p75),
                  'p100', count(*) FILTER (WHERE p100), 'cta', count(*) FILTER (WHERE cta)) FROM visits),
      'split', EXISTS (SELECT 1 FROM visits WHERE split_half),
      'missing', jsonb_build_array('showed_up', 'paying_host'),
      'as_of', now()));
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_form_video_report(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_form_video_report(uuid, timestamptz, timestamptz) TO authenticated, service_role;

COMMIT;
