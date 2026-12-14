-- #4847 M33: setup requests end to end (spec Part 2 sections L, M, N; Seth's decisions on #4847, 12 Dec 2026).
--
--   Send            setup_send_prepare (the sheet: packs, items with "On Mingla", channels with their blocked reasons,
--                   the default channel, the words), setup_request_create (a request with a new 12-character code and a
--                   copy of the pack version's items; a send key makes a second click the same request) and
--                   setup_request_sent (service role, once a channel went: History, the older link stops).
--   Host page       crm_upload_get answers a setup request with its pack-driven page (sections, items, progress; opening
--                   it counts); setup_answer, setup_skip, setup_file_add / setup_file_done / setup_file_remove (files go
--                   straight into the host library, host-library bucket, in the item's group), setup_finish. Every host
--                   action renews the link to 30 days from now. A replaced link answers 410 "revoked".
--   On the card     setup_strip (the Setup strip: pack, items with their source, link state, to sort), setup_link_renew
--                   (a new code for the same request; the old one stops), setup_sort_file (a reply file is filed against
--                   a pack item and ticks it).
--   Replies         setup_reply_whatsapp (a WhatsApp photo or file on a card with an open setup request becomes a To
--                   sort file), setup_reply_email_match + setup_reply_file_prepare (a Gmail reply attachment, only on a
--                   card with an open setup request), setup_reply_file_done.
--   Review          when every needed item is in: History, and "Review and apply setup: <business>" in Next up for the
--                   main owner (48 h). setup_review_get (now → new per brand field, ticks on for empty fields, off for
--                   overwrites, the build brief), setup_apply (writes the ticked fields to the brand, keeps the old
--                   values; the build brief becomes "Build the first offering" in Next up), setup_apply_undo (24 hours).
--   Reminders       setup_sweep_claim (service role): the pack's reminder days (3 and 7) when the page was not opened or
--                   is under half done, stopping on a reply, a logged call or completion; the call task on day 10; an
--                   owner task 3 days before the link expires. setup_reminder_done writes the History line.
--
-- MINGLA-INVARIANT: I-SETUP-ANSWERS-REACH-BRAND-ONLY-THROUGH-REVIEW | issue #4847 | a host's setup answers never write to a
--   brand from the host page: only setup_apply (staff, crm_ctx()) writes brand fields, only the ticked ones, and keeps
--   the old values for a 24-hour undo. Test: issue_4847_setup_requests.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-SETUP-REPLY-FILES-ONLY-OPEN-REQUESTS | issue #4847 | a WhatsApp or email reply file is kept in the host
--   library only when the card has an open setup request (sent, not revoked, not expired); otherwise nothing is kept.
--   Test: issue_4847_setup_requests.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-SETUP-PAGE-SHOWS-BUSINESS-NAME-ONLY | issue #4847 | the host page's view carries the business name,
--   the owner's first name and the request's own items and answers, never another card field. Test:
--   issue_4847_setup_requests.implementor.pg17.test.sql.
--
-- Probe M33:
--   before: select to_regprocedure('public.setup_strip(uuid)');  -- NULL
--   after:  select count(*) from public.setup_applies;           -- 0
-- Rollback: DROP every function named setup_* added here and setup_applies; restore crm_4847_upload_token and
--   crm_upload_get from 20290114164847_issue_4847_m16_upload_history_runs.sql; restore host_files_source_check from M30 and drop
--   host_files.setup_item_key.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── the library takes reply files ─────────────────────────────
ALTER TABLE public.host_files DROP CONSTRAINT host_files_source_check;
ALTER TABLE public.host_files ADD CONSTRAINT host_files_source_check
  CHECK (source IN ('staff','setup_link','brand_group','drive_import','legacy_card','drop_link','whatsapp_reply','email_reply'));
ALTER TABLE public.host_files ADD COLUMN setup_item_key text
  CONSTRAINT host_files_setup_item_check CHECK (setup_item_key IS NULL OR setup_item_key ~ '^[a-z][a-z0-9_]{1,39}$');

-- What was applied to a brand, with the old values for the 24-hour undo.
CREATE TABLE public.setup_applies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id   uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  brand_id    uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  request_id  uuid,
  fields      text[] NOT NULL,
  before      jsonb NOT NULL,
  after       jsonb NOT NULL,
  applied_by  text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz,
  undone_by   text,
  CONSTRAINT setup_applies_undo_pair CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE INDEX setup_applies_by_record ON public.setup_applies (record_id, applied_at DESC);
ALTER TABLE public.setup_applies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.setup_applies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.setup_applies TO service_role;

-- ───────────────────────────── helpers ─────────────────────────────
CREATE FUNCTION public.setup_code_new() RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE v_alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; v_bytes bytea := extensions.gen_random_bytes(12);
        v_out text := ''; i integer;
BEGIN
  FOR i IN 0..11 LOOP
    v_out := v_out || substr(v_alpha, (get_byte(v_bytes, i) % char_length(v_alpha)) + 1, 1);
  END LOOP;
  RETURN v_out;
END;
$$;

CREATE FUNCTION public.setup_link_url(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE WHEN p_code IS NULL THEN NULL ELSE 'https://host.usemingla.com/s/' || p_code END $$;

CREATE FUNCTION public.setup_main_brand(p_record uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((SELECT l.brand_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'brand' AND l.is_main
                     AND l.removed_at IS NULL LIMIT 1), r.brand_id)
    FROM public.crm_records r WHERE r.id = p_record
$$;

-- The words a request speaks with: the person's first name, the business, the owner.
CREATE FUNCTION public.setup_card_tokens(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'first_name', split_part(btrim(COALESCE(c->>'contact', '')), ' ', 1),
    'name', COALESCE(c->>'contact', ''),
    'business', COALESCE((SELECT public.crm_4847_business_line(r.name, public.setup_main_brand(r.id),
                    COALESCE((SELECT l.place_id FROM public.crm_record_links l WHERE l.record_id = r.id AND l.kind = 'place' AND l.is_main
                                AND l.removed_at IS NULL LIMIT 1), r.place_id), r.business_name)
                            FROM public.crm_records r WHERE r.id = p_record), c->>'name', ''),
    'city', COALESCE(c->>'city', ''),
    'owner_email', COALESCE(c->>'owner_email', ''),
    'owner_name', COALESCE(c->>'owner_name', ''),
    'owner_first_name', split_part(btrim(COALESCE(c->>'owner_name', '')), ' ', 1),
    'email', COALESCE(c->>'email', ''),
    'country', COALESCE(c->>'country', ''))
  FROM (SELECT public.automation_4847_card(p_record, 'hosts') AS c) x
$$;

-- An item already on Mingla (the card's main brand has it): it ticks itself and is not asked.
CREATE FUNCTION public.setup_auto_done(p_record uuid, p_auto text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN p_auto IS NULL OR b.id IS NULL THEN false ELSE CASE p_auto
    WHEN 'brand_name' THEN btrim(b.name) <> ''
    WHEN 'brand_logo' THEN b.profile_photo_url IS NOT NULL
    WHEN 'brand_cover' THEN b.cover_media_url IS NOT NULL
    WHEN 'brand_tagline' THEN position(E'\n\n' IN COALESCE(b.description, '')) > 0
    WHEN 'brand_bio' THEN char_length(btrim(COALESCE(b.description, ''))) >= 40
    WHEN 'brand_address' THEN NULLIF(btrim(COALESCE(b.address, '')), '') IS NOT NULL
    WHEN 'brand_hours' THEN EXISTS (SELECT 1 FROM public.brand_hours h WHERE h.brand_id = b.id AND NOT h.is_closed)
    WHEN 'brand_contact_email' THEN NULLIF(btrim(COALESCE(b.contact_email, '')), '') IS NOT NULL
    WHEN 'brand_contact_phone' THEN NULLIF(btrim(COALESCE(b.contact_phone, '')), '') IS NOT NULL
    WHEN 'brand_links' THEN b.social_links <> '{}'::jsonb
    WHEN 'brand_team' THEN (SELECT count(*) FROM public.brand_team_members m WHERE m.brand_id = b.id AND m.accepted_at IS NOT NULL
                              AND m.removed_at IS NULL) >= 2
    WHEN 'payouts' THEN b.stripe_payouts_enabled OR b.paystack_subaccount_code IS NOT NULL
    ELSE false END END
  FROM (SELECT 1) one LEFT JOIN public.brands b ON b.id = public.setup_main_brand(p_record) AND b.deleted_at IS NULL
$$;

CREATE FUNCTION public.setup_section_words(p_section text, p_pack_icp text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_section WHEN 'page' THEN 'Your page' WHEN 'team' THEN 'Your team' WHEN 'payouts' THEN 'Getting paid'
    ELSE CASE p_pack_icp WHEN 'event_organizer' THEN 'Your first event' WHEN 'community_host' THEN 'Your first gathering'
                         WHEN 'experience_host' THEN 'Your first experience' WHEN 'partner_org' THEN 'Working together'
                         ELSE 'Your first offering' END END
$$;

CREATE FUNCTION public.setup_source_words(p_source text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_source WHEN 'on_mingla' THEN 'On Mingla' WHEN 'link' THEN 'From link' WHEN 'whatsapp_reply' THEN 'WhatsApp reply'
                       WHEN 'email_reply' THEN 'Email reply' WHEN 'staff' THEN 'Added by staff' ELSE 'Waiting' END
$$;

-- An item's done state from its answer or files (a files item needs its minimum).
CREATE FUNCTION public.setup_item_filled(p_item jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_item->>'kind'
    WHEN 'pointer' THEN false
    WHEN 'file' THEN jsonb_array_length(COALESCE(p_item->'files', '[]'::jsonb)) >= 1
    WHEN 'files' THEN jsonb_array_length(COALESCE(p_item->'files', '[]'::jsonb)) >= GREATEST(COALESCE((p_item->'options'->>'min')::integer, 1), 1)
    ELSE p_item ? 'value' AND p_item->'value' IS NOT NULL AND p_item->'value' <> 'null'::jsonb
  END
$$;

-- Counts for a request's items (the asked ones; Payouts is a pointer, counted apart).
CREATE FUNCTION public.setup_counts(p_items jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'done', count(*) FILTER (WHERE (i->>'kind') <> 'pointer' AND COALESCE((i->>'done')::boolean, false)),
    'total', count(*) FILTER (WHERE (i->>'kind') <> 'pointer' AND (COALESCE((i->>'asked')::boolean, true) OR COALESCE((i->>'done')::boolean, false))),
    'needed_left', count(*) FILTER (WHERE (i->>'kind') <> 'pointer' AND COALESCE((i->>'asked')::boolean, true)
                                     AND COALESCE((i->>'required')::boolean, false) AND NOT COALESCE((i->>'done')::boolean, false)),
    'skipped', count(*) FILTER (WHERE COALESCE((i->>'skipped')::boolean, false)))
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) i
$$;

-- The newest setup request on a card (open or not), and the open one (sent, not replaced, not expired).
CREATE FUNCTION public.setup_latest(p_record uuid) RETURNS public.crm_upload_tokens
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.* FROM public.crm_upload_tokens t WHERE t.record_id = p_record AND t.kind = 'setup' AND t.sent_at IS NOT NULL
   ORDER BY t.sent_at DESC LIMIT 1
$$;

CREATE FUNCTION public.setup_open(p_record uuid) RETURNS public.crm_upload_tokens
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.* FROM public.crm_upload_tokens t WHERE t.record_id = p_record AND t.kind = 'setup' AND t.sent_at IS NOT NULL
     AND t.revoked_at IS NULL AND t.expires_at > now()
   ORDER BY t.sent_at DESC LIMIT 1
$$;

CREATE FUNCTION public.setup_state(t public.crm_upload_tokens) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE WHEN t.token_sha256 IS NULL OR t.sent_at IS NULL THEN 'not_sent'
              WHEN t.finished_at IS NOT NULL THEN 'done'
              WHEN t.revoked_at IS NOT NULL THEN 'revoked'
              WHEN t.expires_at <= now() THEN 'expired'
              WHEN t.first_opened_at IS NOT NULL THEN 'opened'
              ELSE 'sent' END
$$;

-- A reply (email, WhatsApp, a logged inbound touch) or a call where they were reached, since a time.
CREATE FUNCTION public.setup_heard_since(p_record uuid, p_since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at > p_since
                   AND (a.direction = 'inbound' OR (a.call_outcome IS NOT NULL AND a.call_outcome NOT IN ('no_answer','wrong_number'))))
      OR EXISTS (SELECT 1 FROM public.crm_email_log e WHERE e.record_id = p_record AND e.direction = 'inbound' AND e.sent_at > p_since)
      OR EXISTS (SELECT 1 FROM public.whatsapp_messages m JOIN public.whatsapp_threads w ON w.id = m.thread_id
                  WHERE w.record_id = p_record AND m.direction = 'inbound' AND m.occurred_at > p_since)
$$;

-- The pack summary line in the email: "Your page · 8 things" etc.
CREATE FUNCTION public.setup_summary(p_items jsonb, p_icp text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('section', s.section, 'label', public.setup_section_words(s.section, p_icp), 'count', s.n)
                            ORDER BY array_position(ARRAY['page','offering','team','payouts'], s.section)), '[]'::jsonb)
    FROM (SELECT i->>'section' AS section, count(*) AS n FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) i
           WHERE COALESCE((i->>'asked')::boolean, true) AND i->>'kind' <> 'pointer' GROUP BY 1) s
$$;

-- ───────────────────────────── the request: items, view ─────────────────────────────
-- A pack version's items for one card: each item resolved, "On Mingla" ticked and not asked, optional items off when
-- the pack says off or the sheet switched them off (p_off), or on when the sheet switched them on (p_on).
CREATE FUNCTION public.setup_request_items(p_record uuid, p_pack uuid, p_version integer, p_off text[], p_on text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(
           i || jsonb_build_object(
             'on_mingla', public.setup_auto_done(p_record, i->>'auto'),
             'asked', NOT public.setup_auto_done(p_record, i->>'auto')
                      AND (i->>'kind' = 'pointer' OR COALESCE((i->>'required')::boolean, false)
                           OR ((NOT COALESCE((i->>'off')::boolean, false) OR (i->>'key') = ANY (COALESCE(p_on, ARRAY[]::text[])))
                               AND NOT (i->>'key') = ANY (COALESCE(p_off, ARRAY[]::text[])))),
             'done', public.setup_auto_done(p_record, i->>'auto'),
             'source', CASE WHEN public.setup_auto_done(p_record, i->>'auto') THEN 'on_mingla' END,
             'files', '[]'::jsonb, 'skipped', false) - 'off'
           ORDER BY n), '[]'::jsonb)
    FROM public.setup_pack_versions v,
         jsonb_array_elements(public.setup_items_json(v.items)) WITH ORDINALITY AS x(i, n)
   WHERE v.pack_id = p_pack AND v.version = p_version
$$;

-- What the host page shows (nothing from the card but the business name and the owner's first name).
CREATE FUNCTION public.setup_page_view(t public.crm_upload_tokens) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'version', 2,
    'business', k->>'business',
    'first_name', NULLIF(k->>'first_name', ''),
    'owner_first_name', NULLIF(k->>'owner_first_name', ''),
    'pack', t.pack_label,
    'expires_at', t.expires_at,
    'finished', t.finished_at IS NOT NULL,
    'counts', public.setup_counts(t.items),
    'currency', CASE k->>'country' WHEN 'US' THEN 'USD' WHEN 'GB' THEN 'GBP' WHEN 'GH' THEN 'GHS' ELSE 'NGN' END,
    'sections', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'key', s.section, 'label', public.setup_section_words(s.section, p.icp),
                   'items', s.items) ORDER BY array_position(ARRAY['page','offering','team','payouts'], s.section)), '[]'::jsonb)
                   FROM (SELECT i->>'section' AS section,
                                jsonb_agg(jsonb_build_object('key', i->>'key', 'label', i->>'label', 'hint', i->>'hint',
                                  'example', i->>'example', 'kind', i->>'kind', 'options', i->'options',
                                  'required', COALESCE((i->>'required')::boolean, false),
                                  'done', COALESCE((i->>'done')::boolean, false), 'skipped', COALESCE((i->>'skipped')::boolean, false),
                                  'value', i->'value',
                                  'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'kind', f.kind,
                                               'size_bytes', f.size_bytes, 'has_thumb', f.thumb_path IS NOT NULL) ORDER BY f.added_at), '[]'::jsonb)
                                              FROM public.host_files f
                                             WHERE f.record_id = t.record_id AND f.id::text IN (SELECT jsonb_array_elements_text(COALESCE(i->'files', '[]'::jsonb)))
                                               AND f.archived_at IS NULL)) ORDER BY n) AS items
                           FROM jsonb_array_elements(t.items) WITH ORDINALITY AS x(i, n)
                          WHERE COALESCE((i->>'asked')::boolean, true)
                          GROUP BY 1) s))
  FROM (SELECT public.setup_card_tokens(t.record_id) AS k) kk
  LEFT JOIN public.setup_packs p ON p.id = t.pack_id
$$;

-- The card's view of a request (staff).
CREATE FUNCTION public.setup_request_json(t public.crm_upload_tokens) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', t.id, 'state', public.setup_state(t), 'pack_id', t.pack_id, 'pack', t.pack_label, 'version', t.pack_version,
    'url', CASE WHEN t.revoked_at IS NULL THEN public.setup_link_url(t.link_code) END,
    'sent_at', t.sent_at, 'sent_via', to_jsonb(t.sent_via), 'sent_by_name', public.ops_name(t.created_by),
    'first_opened_at', t.first_opened_at, 'last_activity_at', t.last_activity_at, 'expires_at', t.expires_at,
    'days_left', GREATEST(0, ceil(extract(epoch FROM (t.expires_at - now())) / 86400))::integer,
    'finished_at', t.finished_at, 'reviewed_at', t.reviewed_at, 'revoked_at', t.revoked_at,
    'reminders_sent', t.reminders_sent, 'last_reminder_at', t.last_reminder_at,
    'next_reminder_at', (SELECT t.sent_at + make_interval(days => (d)::text::integer)
                           FROM public.setup_pack_versions v, jsonb_array_elements(v.reminders->'days') WITH ORDINALITY AS x(d, n)
                          WHERE v.pack_id = t.pack_id AND v.version = t.pack_version AND n = t.reminders_sent + 1
                            AND t.finished_at IS NULL AND t.revoked_at IS NULL),
    'counts', public.setup_counts(t.items),
    'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', i->>'key', 'label', i->>'label', 'section', i->>'section',
                'kind', i->>'kind', 'required', COALESCE((i->>'required')::boolean, false),
                'asked', COALESCE((i->>'asked')::boolean, true), 'done', COALESCE((i->>'done')::boolean, false),
                'skipped', COALESCE((i->>'skipped')::boolean, false), 'source', i->>'source',
                'source_words', public.setup_source_words(CASE WHEN COALESCE((i->>'done')::boolean, false) THEN i->>'source' END),
                'at', i->>'at', 'files', COALESCE(jsonb_array_length(i->'files'), 0),
                'file_target', i->>'kind' IN ('file','files')) ORDER BY n), '[]'::jsonb)
                FROM jsonb_array_elements(t.items) WITH ORDINALITY AS x(i, n)),
    'sections', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', s.section, 'label', public.setup_section_words(s.section, p.icp),
                   'done', s.done, 'total', s.total) ORDER BY array_position(ARRAY['page','offering','team','payouts'], s.section)), '[]'::jsonb)
                   FROM (SELECT i->>'section' AS section,
                                count(*) FILTER (WHERE COALESCE((i->>'done')::boolean, false)) AS done,
                                count(*) FILTER (WHERE COALESCE((i->>'asked')::boolean, true) OR COALESCE((i->>'done')::boolean, false)) AS total
                           FROM jsonb_array_elements(t.items) i GROUP BY 1) s))
  FROM (SELECT 1) one LEFT JOIN public.setup_packs p ON p.id = t.pack_id
$$;

-- When every needed item is in: History, and "Review and apply" in the main owner's Next up (once per request).
CREATE FUNCTION public.setup_check_complete(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; c jsonb; v_alert uuid; v_owner text; k jsonb;
BEGIN
  SELECT * INTO t FROM public.crm_upload_tokens x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR t.finished_at IS NOT NULL THEN RETURN false; END IF;
  c := public.setup_counts(t.items);
  IF (c->>'needed_left')::integer > 0 THEN RETURN false; END IF;
  UPDATE public.crm_upload_tokens SET finished_at = now() WHERE id = t.id;
  k := public.setup_card_tokens(t.record_id);
  PERFORM public.host_library_note(t.record_id, NULL, 'system',
    format('Setup complete: %s of %s%s.', c->>'done', c->>'total',
           CASE WHEN (c->>'skipped')::integer > 0 THEN format(', %s optional skipped', c->>'skipped') ELSE '' END));
  v_alert := public.crm_4847_alert_raise(t.record_id, 'hosts', 'task', left('Review and apply setup: ' || COALESCE(NULLIF(k->>'business', ''), 'this host'), 200),
               now() + interval '48 hours', 'setup_review:' || t.id,
               jsonb_build_object('verb', 'review_setup', 'request_id', t.id, 'source', 'setup_request'));
  -- The older "Build page" task is the same job: clear it.
  UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = 'system', clear_reason = 'Replaced by Review and apply setup.'
   WHERE a.dedupe_key = 'build_page:' || t.record_id AND a.cleared_at IS NULL;
  IF v_alert IS NOT NULL THEN
    SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = t.record_id ORDER BY o.is_main DESC, o.added_at LIMIT 1;
    IF v_owner IS NOT NULL THEN
      PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'Review and apply setup: ' || COALESCE(k->>'business', ''),
                                           'Every needed item is in. Review the answers and apply them to their page within 48 hours.');
    END IF;
  END IF;
  RETURN true;
END;
$$;

-- One item's change on a request: merge the patch, renew the link, note the activity, check completion.
CREATE FUNCTION public.setup_item_patch(p_id uuid, p_item text, p_patch jsonb, p_host boolean) RETURNS public.crm_upload_tokens
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  UPDATE public.crm_upload_tokens SET items = (
           SELECT jsonb_agg(CASE WHEN i->>'key' = p_item THEN
                    (i || p_patch) || jsonb_build_object('done', public.setup_item_filled(i || p_patch))
                  ELSE i END ORDER BY n)
             FROM jsonb_array_elements(items) WITH ORDINALITY AS x(i, n)),
         last_activity_at = CASE WHEN p_host THEN now() ELSE last_activity_at END,
         expires_at = CASE WHEN p_host THEN GREATEST(expires_at, now() + interval '30 days') ELSE expires_at END
   WHERE id = p_id RETURNING * INTO t;
  PERFORM public.setup_check_complete(t.id);
  SELECT * INTO t FROM public.crm_upload_tokens x WHERE x.id = p_id;
  RETURN t;
END;
$$;

-- ───────────────────────────── the host page (service role, host-setup-upload) ─────────────────────────────
-- Copied from 20290114164847_issue_4847_m16_upload_history_runs.sql; #4847 M33: a replaced link stops (410).
CREATE OR REPLACE FUNCTION public.crm_4847_upload_token(p_hash text, p_count boolean) RETURNS public.crm_upload_tokens
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  SELECT * INTO t FROM public.crm_upload_tokens WHERE token_sha256 = lower(p_hash) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002'; END IF;
  IF t.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'revoked: This link was replaced by a newer one.' USING ERRCODE = 'P0001'; END IF;
  IF t.expires_at <= now() THEN RAISE EXCEPTION 'expired: This link has expired.' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_records r WHERE r.id = t.record_id AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not_found: This link is not valid.' USING ERRCODE = 'P0002';
  END IF;
  IF p_count THEN
    IF t.used_count >= (CASE WHEN t.kind = 'setup' THEN 2000 ELSE 300 END) THEN
      RAISE EXCEPTION 'rate_limited: Too many changes on this link. Ask us for a new one.' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.crm_upload_tokens SET used_count = used_count + 1 WHERE token_sha256 = t.token_sha256 RETURNING * INTO t;
  END IF;
  RETURN t;
END;
$$;

-- Copied from M16; #4847 M33: a setup request answers with its pack-driven page, and opening it counts.
CREATE OR REPLACE FUNCTION public.crm_upload_get(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_first boolean;
BEGIN
  t := public.crm_4847_upload_token(p_hash, false);
  IF t.kind = 'setup' THEN
    v_first := t.first_opened_at IS NULL;
    UPDATE public.crm_upload_tokens SET first_opened_at = COALESCE(first_opened_at, now()), last_opened_at = now()
     WHERE token_sha256 = t.token_sha256 RETURNING * INTO t;
    IF v_first THEN
      PERFORM public.host_library_note(t.record_id, NULL, 'system', 'Opened the setup page.');
    END IF;
    RETURN public.setup_page_view(t);
  END IF;
  RETURN public.crm_4847_upload_view(t);
END;
$$;

-- The request row behind a hash, for an action (setup requests only).
CREATE FUNCTION public.setup_by_hash(p_hash text) RETURNS public.crm_upload_tokens
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  t := public.crm_4847_upload_token(p_hash, true);
  IF t.kind <> 'setup' THEN RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023'; END IF;
  RETURN t;
END;
$$;

-- A typed answer, checked by the item's kind. An empty value clears it.
CREATE FUNCTION public.setup_answer_check(p_item jsonb, p_value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE k text := p_item->>'kind'; o jsonb := COALESCE(p_item->'options', '{}'::jsonb); v_text text; v_n numeric; e jsonb;
        v_cols text[]; v_out jsonb := '[]'::jsonb; v_row jsonb; c text; v_max integer;
BEGIN
  IF p_value IS NULL OR p_value = 'null'::jsonb OR p_value = '""'::jsonb OR p_value = '[]'::jsonb THEN RETURN NULL; END IF;
  IF k IN ('text','long_text') THEN
    IF jsonb_typeof(p_value) <> 'string' THEN RAISE EXCEPTION 'invalid_answer: Type your answer.' USING ERRCODE = '22023'; END IF;
    v_text := btrim(p_value #>> '{}');
    IF v_text = '' THEN RETURN NULL; END IF;
    IF char_length(v_text) > COALESCE((o->>'max_len')::integer, CASE k WHEN 'text' THEN 200 ELSE 2000 END) THEN
      RAISE EXCEPTION 'invalid_answer: Keep it to % characters.', COALESCE((o->>'max_len')::integer, CASE k WHEN 'text' THEN 200 ELSE 2000 END) USING ERRCODE = '22023';
    END IF;
    IF o->>'format' = 'email' AND v_text !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' THEN
      RAISE EXCEPTION 'invalid_answer: That email doesn''t look right.' USING ERRCODE = '22023';
    END IF;
    IF o->>'format' = 'phone' AND v_text !~ '^\+?[0-9 ()-]{6,24}$' THEN
      RAISE EXCEPTION 'invalid_answer: That phone number doesn''t look right.' USING ERRCODE = '22023';
    END IF;
    RETURN to_jsonb(v_text);
  ELSIF k = 'number' THEN
    IF jsonb_typeof(p_value) <> 'number' THEN RAISE EXCEPTION 'invalid_answer: Type a number.' USING ERRCODE = '22023'; END IF;
    v_n := (p_value #>> '{}')::numeric;
    IF v_n < COALESCE((o->>'min')::numeric, 0) OR v_n > COALESCE((o->>'max')::numeric, 1000000) THEN
      RAISE EXCEPTION 'invalid_answer: Type a number from % to %.', COALESCE(o->>'min', '0'), COALESCE(o->>'max', '1000000') USING ERRCODE = '22023';
    END IF;
    RETURN p_value;
  ELSIF k = 'choice' THEN
    IF jsonb_typeof(p_value) <> 'string' OR NOT (o->'choices') @> jsonb_build_array(p_value) THEN
      RAISE EXCEPTION 'invalid_answer: Pick one of the options.' USING ERRCODE = '22023';
    END IF;
    RETURN p_value;
  ELSIF k = 'multi' THEN
    IF jsonb_typeof(p_value) <> 'array' OR NOT (o->'choices') @> p_value THEN
      RAISE EXCEPTION 'invalid_answer: Pick from the options.' USING ERRCODE = '22023';
    END IF;
    RETURN p_value;
  ELSIF k = 'date' THEN
    IF jsonb_typeof(p_value) <> 'string' OR (p_value #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_answer: Pick a date.' USING ERRCODE = '22023';
    END IF;
    PERFORM (p_value #>> '{}')::date;
    RETURN p_value;
  ELSIF k = 'datetime' THEN
    IF jsonb_typeof(p_value) <> 'string' OR (p_value #>> '{}') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' THEN
      RAISE EXCEPTION 'invalid_answer: Pick a date and a time.' USING ERRCODE = '22023';
    END IF;
    PERFORM (p_value #>> '{}')::timestamp;
    RETURN p_value;
  ELSIF k = 'hours' THEN
    IF jsonb_typeof(p_value) <> 'object' OR jsonb_typeof(p_value->'days') <> 'array' THEN
      RAISE EXCEPTION 'invalid_answer: Pick the days and times.' USING ERRCODE = '22023';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_value->'days') x LOOP
      IF (e->>'d') !~ '^[0-6]$' OR COALESCE(e->>'open', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' OR COALESCE(e->>'close', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' THEN
        RAISE EXCEPTION 'invalid_answer: Each open day needs an opening and a closing time.' USING ERRCODE = '22023';
      END IF;
      v_out := v_out || jsonb_build_array(jsonb_build_object('d', (e->>'d')::integer, 'open', e->>'open', 'close', e->>'close'));
    END LOOP;
    IF jsonb_array_length(v_out) = 0 THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('days', v_out);
  ELSIF k = 'rows' THEN
    IF jsonb_typeof(p_value) = 'object' AND COALESCE((p_value->>'none')::boolean, false) AND o ? 'none_label' THEN
      RETURN jsonb_build_object('none', true);
    END IF;
    IF jsonb_typeof(p_value) <> 'array' THEN RAISE EXCEPTION 'invalid_answer: Add a row.' USING ERRCODE = '22023'; END IF;
    v_max := COALESCE((o->>'max')::integer, 12);
    SELECT array_agg(c2->>'key') INTO v_cols FROM jsonb_array_elements(COALESCE(o->'columns', '[]'::jsonb)) c2;
    FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
      IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'invalid_answer: Add a row.' USING ERRCODE = '22023'; END IF;
      v_row := '{}'::jsonb;
      FOREACH c IN ARRAY COALESCE(v_cols, ARRAY[]::text[]) LOOP
        IF e ? c AND e->c <> 'null'::jsonb AND btrim(e->>c) <> '' THEN
          IF char_length(e->>c) > 200 THEN RAISE EXCEPTION 'invalid_answer: Keep each box to 200 characters.' USING ERRCODE = '22023'; END IF;
          v_row := v_row || jsonb_build_object(c, CASE WHEN jsonb_typeof(e->c) = 'number' THEN e->c ELSE to_jsonb(btrim(e->>c)) END);
        END IF;
      END LOOP;
      IF v_row <> '{}'::jsonb THEN v_out := v_out || jsonb_build_array(v_row); END IF;
    END LOOP;
    IF jsonb_array_length(v_out) > v_max THEN RAISE EXCEPTION 'invalid_answer: Add up to % rows.', v_max USING ERRCODE = '22023'; END IF;
    IF jsonb_array_length(v_out) = 0 THEN RETURN NULL; END IF;
    RETURN v_out;
  ELSIF k = 'money' THEN
    IF jsonb_typeof(p_value) <> 'object' OR jsonb_typeof(p_value->'amount') <> 'number' OR (p_value->>'amount')::numeric < 0
       OR (p_value->>'amount')::numeric > 100000000 OR COALESCE(p_value->>'currency', '') !~ '^[A-Z]{3}$' THEN
      RAISE EXCEPTION 'invalid_answer: Type an amount.' USING ERRCODE = '22023';
    END IF;
    IF char_length(COALESCE(p_value->>'note', '')) > 200 THEN RAISE EXCEPTION 'invalid_answer: Keep the note to 200 characters.' USING ERRCODE = '22023'; END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object('amount', p_value->'amount', 'currency', p_value->>'currency',
                                                'note', NULLIF(btrim(COALESCE(p_value->>'note', '')), '')));
  ELSIF k = 'address' THEN
    v_text := btrim(COALESCE(CASE WHEN jsonb_typeof(p_value) = 'object' THEN p_value->>'text' ELSE p_value #>> '{}' END, ''));
    IF v_text = '' THEN RETURN NULL; END IF;
    IF char_length(v_text) > 300 THEN RAISE EXCEPTION 'invalid_answer: Keep the address to 300 characters.' USING ERRCODE = '22023'; END IF;
    RETURN jsonb_build_object('text', v_text);
  END IF;
  RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023';
END;
$$;

CREATE FUNCTION public.setup_answer(p_hash text, p_item text, p_value jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_item jsonb; v_val jsonb; v_was boolean;
BEGIN
  t := public.setup_by_hash(p_hash);
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item AND COALESCE((i->>'asked')::boolean, true);
  IF v_item IS NULL OR v_item->>'kind' IN ('file','files','pointer') THEN
    RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023';
  END IF;
  v_val := public.setup_answer_check(v_item, p_value);
  v_was := COALESCE((v_item->>'done')::boolean, false);
  t := public.setup_item_patch(t.id, p_item,
         CASE WHEN v_val IS NULL THEN jsonb_build_object('value', NULL, 'source', NULL, 'at', NULL)
              ELSE jsonb_build_object('value', v_val, 'source', 'link', 'at', now(), 'skipped', false) END, true);
  IF NOT v_was AND v_val IS NOT NULL THEN
    PERFORM public.host_library_note(t.record_id, NULL, 'system', format('Added %s through the setup page.', v_item->>'label'));
  END IF;
  RETURN public.setup_page_view(t);
END;
$$;

CREATE FUNCTION public.setup_skip(p_hash text, p_item text, p_skip boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_item jsonb;
BEGIN
  t := public.setup_by_hash(p_hash);
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item AND COALESCE((i->>'asked')::boolean, true);
  IF v_item IS NULL OR COALESCE((v_item->>'required')::boolean, false) THEN
    RAISE EXCEPTION 'invalid_item: Only an optional item can be skipped.' USING ERRCODE = '22023';
  END IF;
  t := public.setup_item_patch(t.id, p_item, jsonb_build_object('skipped', COALESCE(p_skip, true)), true);
  RETURN public.setup_page_view(t);
END;
$$;

-- A file for an item: a host library row in the item's group (host-library bucket); the function signs the upload.
CREATE FUNCTION public.setup_file_add(p_hash text, p_item text, p_name text, p_mime text, p_size bigint, p_has_thumb boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_item jsonb; v_mime text := lower(split_part(btrim(COALESCE(p_mime, '')), ';', 1)); v_kind text;
        v_name text := public.ops_one_line(p_name); v_id uuid := gen_random_uuid(); v_accept text; v_group text; v_sub text; f public.host_files;
        v_max integer;
BEGIN
  t := public.setup_by_hash(p_hash);
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item AND COALESCE((i->>'asked')::boolean, true);
  IF v_item IS NULL OR v_item->>'kind' NOT IN ('file','files') THEN
    RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023';
  END IF;
  v_kind := public.host_library_kind(v_mime);
  v_accept := COALESCE(v_item->'options'->>'accept', 'any');
  IF v_kind IS NULL OR (v_accept = 'image' AND v_kind <> 'image') OR (v_accept = 'image_video' AND v_kind NOT IN ('image','video')) THEN
    RAISE EXCEPTION '%', CASE v_accept WHEN 'image' THEN 'invalid_file: Send a picture: JPEG, PNG, WebP, GIF or HEIC.'
                                       WHEN 'image_video' THEN 'invalid_file: Send a picture or a video (MP4 or MOV).'
                                       ELSE 'invalid_file: Send a picture, a PDF or an Office file.' END USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 THEN RAISE EXCEPTION 'invalid_file: That file is empty.' USING ERRCODE = '22023'; END IF;
  IF p_size > public.host_library_max_bytes(v_kind) THEN
    RAISE EXCEPTION 'file_too_big: %', CASE v_kind WHEN 'image' THEN 'A picture can be up to 15 MB.' WHEN 'video' THEN 'A video can be up to 100 MB.'
                                                  ELSE 'A file can be up to 25 MB.' END USING ERRCODE = '22023';
  END IF;
  v_max := CASE WHEN v_item->>'kind' = 'file' THEN 3 ELSE COALESCE((v_item->'options'->>'max')::integer, 20) END;
  IF jsonb_array_length(COALESCE(v_item->'files', '[]'::jsonb)) >= v_max THEN
    RAISE EXCEPTION 'too_many_files: That is enough for this item (% at most).', v_max USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.host_files x WHERE x.upload_token_sha256 = t.token_sha256) >= 200 THEN
    RAISE EXCEPTION 'too_many_files: We have enough files for now. Reply to our email if something is missing.' USING ERRCODE = '22023';
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN v_name := v_item->>'label'; END IF;
  v_group := COALESCE(v_item->'lands_in'->>'group', 'documents');
  v_sub := CASE WHEN v_group = 'brand_assets' THEN v_item->'lands_in'->>'sub' END;
  INSERT INTO public.host_files (id, record_id, grp, sub_label, kind, name, mime, size_bytes, bucket, storage_path, thumb_path,
                                 source, upload_token_sha256, setup_item_key, added_by, added_via)
  VALUES (v_id, t.record_id, v_group, v_sub, v_kind, v_name, v_mime, p_size, 'host-library',
          'r/' || t.record_id || '/' || v_id || '/source',
          CASE WHEN COALESCE(p_has_thumb, false) AND v_kind IN ('image','video') THEN 'r/' || t.record_id || '/' || v_id || '/thumb.jpg' END,
          'setup_link', t.token_sha256, p_item, 'host-upload@usemingla.com', 'setup_link')
  RETURNING * INTO f;
  RETURN jsonb_build_object('file_id', f.id, 'bucket', 'host-library', 'path', f.storage_path, 'thumb_path', f.thumb_path,
                            'max_bytes', public.host_library_max_bytes(v_kind));
END;
$$;

-- The upload finished (the bytes are there at the size we were told): the file joins the item.
CREATE FUNCTION public.setup_file_done(p_hash text, p_item text, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; f public.host_files; v_bytes bigint; v_files jsonb; v_label text;
BEGIN
  t := public.setup_by_hash(p_hash);
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_file AND x.record_id = t.record_id AND x.upload_token_sha256 = t.token_sha256
     AND x.setup_item_key = p_item AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That upload is not on this link.' USING ERRCODE = 'P0002'; END IF;
  v_bytes := public.host_file_object_bytes(f.bucket, f.storage_path);
  IF v_bytes IS NULL OR v_bytes <> f.size_bytes THEN
    RAISE EXCEPTION 'not_uploaded: The file did not finish uploading. Try again.' USING ERRCODE = '22023';
  END IF;
  IF f.uploaded_at IS NULL THEN
    UPDATE public.host_files SET uploaded_at = now(),
           thumb_path = CASE WHEN thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', thumb_path) IS NULL THEN NULL ELSE thumb_path END
     WHERE id = f.id;
  END IF;
  SELECT COALESCE(i->'files', '[]'::jsonb), i->>'label' INTO v_files, v_label FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item;
  IF v_files IS NULL THEN RAISE EXCEPTION 'invalid_item: Pick one of the items on the page.' USING ERRCODE = '22023'; END IF;
  IF NOT v_files @> jsonb_build_array(p_file::text) THEN v_files := v_files || jsonb_build_array(p_file::text); END IF;
  PERFORM public.host_library_note(t.record_id, NULL, 'system', format('Added %s (%s) through the setup page.', f.name, v_label));
  t := public.setup_item_patch(t.id, p_item, jsonb_build_object('files', v_files, 'source', 'link', 'at', now(), 'skipped', false), true);
  RETURN public.setup_page_view(t);
END;
$$;

CREATE FUNCTION public.setup_file_remove(p_hash text, p_item text, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_files jsonb;
BEGIN
  t := public.setup_by_hash(p_hash);
  UPDATE public.host_files SET archived_at = now(), archived_by = 'host-upload@usemingla.com',
         archive_reason = 'Removed by the host on the setup page', purge_after = now() + interval '30 days'
   WHERE id = p_file AND record_id = t.record_id AND upload_token_sha256 = t.token_sha256 AND setup_item_key = p_item AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That upload is not on this link.' USING ERRCODE = 'P0002'; END IF;
  SELECT COALESCE(jsonb_agg(x) FILTER (WHERE x <> to_jsonb(p_file::text)), '[]'::jsonb) INTO v_files
    FROM jsonb_array_elements((SELECT COALESCE(i->'files', '[]'::jsonb) FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item)) x;
  t := public.setup_item_patch(t.id, p_item, jsonb_build_object('files', v_files), true);
  RETURN public.setup_page_view(t);
END;
$$;

-- Finish: only once every needed item is in (the page enables it then).
CREATE FUNCTION public.setup_finish(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  t := public.setup_by_hash(p_hash);
  IF (public.setup_counts(t.items)->>'needed_left')::integer > 0 THEN
    RAISE EXCEPTION 'not_finished: A few needed items are still empty.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.setup_check_complete(t.id);
  UPDATE public.crm_upload_tokens SET last_activity_at = now() WHERE id = t.id RETURNING * INTO t;
  RETURN public.setup_page_view(t);
END;
$$;

-- The thumbnails the page may show (its own uploads, for 5-minute links the function makes).
CREATE FUNCTION public.setup_page_thumbs(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  t := public.crm_4847_upload_token(p_hash, false);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'bucket', 'host-library',
                     'path', COALESCE(CASE WHEN f.thumb_path IS NOT NULL AND public.host_file_object_bytes('host-library', f.thumb_path) IS NOT NULL THEN f.thumb_path END,
                                      CASE WHEN f.kind = 'image' THEN f.storage_path END)))
                     FROM public.host_files f
                    WHERE f.upload_token_sha256 = t.token_sha256 AND f.archived_at IS NULL AND f.uploaded_at IS NOT NULL
                      AND (f.thumb_path IS NOT NULL OR f.kind = 'image')), '[]'::jsonb);
END;
$$;

-- ───────────────────────────── sending (staff) ─────────────────────────────
-- Everything the "Send setup request" sheet needs for one card and one pack.
CREATE FUNCTION public.setup_send_prepare(p_record uuid, p_pack uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; v_pack uuid; p public.setup_packs; w public.setup_pack_versions; k jsonb;
        v_email_ok boolean := true; v_email_code text; v_email_why text; v_phone text; v_wa_why text; v_wa_code text;
        v_live boolean; v_tpl text; v_default text[]; v_wa_ok_live boolean; v_wa_manual boolean; v_price numeric; v_draft boolean := false;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  v_pack := COALESCE(p_pack, public.setup_pack_for_record(r.id));
  SELECT * INTO p FROM public.setup_packs x WHERE x.id = v_pack AND x.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup pack is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = p.id AND x.version = p.current_version;
  IF NOT FOUND THEN
    v_draft := true;
    SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = p.id ORDER BY x.version DESC LIMIT 1;
  END IF;
  k := public.setup_card_tokens(r.id);
  -- Email: the card email's own refusals (no email, Do not contact, Warm intro only, unsubscribed or bounced).
  BEGIN
    PERFORM public.crm_card_email_prepare(r.id, 'hosts');
  EXCEPTION WHEN OTHERS THEN
    v_email_ok := false;
    v_email_code := split_part(SQLERRM, ':', 1);
    v_email_why := btrim(substr(SQLERRM, position(':' IN SQLERRM) + 1));
  END;
  -- WhatsApp: a phone, not Do not contact or Warm intro only, no STOP; live sending needs the inbox switched on and
  -- the template approved, else a person sends it from their own WhatsApp ("Open in WhatsApp").
  SELECT i.value_key INTO v_phone FROM public.crm_record_identifiers i
   WHERE i.record_id = r.id AND i.kind = 'phone' AND i.status = 'ok' ORDER BY i.created_at, i.id LIMIT 1;
  v_live := COALESCE((SELECT (s.value->>'inbox_live')::boolean FROM public.ops_settings s WHERE s.key = 'whatsapp'), false);
  v_tpl := public.setup_template_state(COALESCE(w.whatsapp->>'request_template', 'mingla_setup_request'));
  IF r.contact_rule = 'do_not_contact' THEN v_wa_code := 'do_not_contact'; v_wa_why := 'This card is marked Do not contact.';
  ELSIF r.contact_rule = 'warm_intro_only' THEN v_wa_code := 'warm_intro_only'; v_wa_why := 'This card is marked Warm intro only. Ask the person who knows them.';
  ELSIF v_phone IS NULL THEN v_wa_code := 'no_phone'; v_wa_why := 'This card has no phone number. Add one under Contacts first.';
  ELSIF EXISTS (SELECT 1 FROM public.whatsapp_threads x WHERE x.wa_e164 = v_phone AND x.opted_out_at IS NOT NULL) THEN
    v_wa_code := 'stop'; v_wa_why := 'They sent STOP on WhatsApp.';
  END IF;
  v_wa_ok_live := v_wa_code IS NULL AND v_live AND v_tpl = 'approved';
  v_wa_manual := v_wa_code IS NULL AND NOT v_wa_ok_live;
  IF v_wa_code IS NULL AND NOT v_live THEN v_wa_why := 'WhatsApp isn''t switched on yet. Open it in WhatsApp with the words written in.';
  ELSIF v_wa_code IS NULL AND v_tpl <> 'approved' THEN v_wa_why := 'The WhatsApp template isn''t approved yet. Open it in WhatsApp with the words written in.';
  END IF;
  v_price := (SELECT (s.value->'prices'->(k->>'country')->>'utility')::numeric FROM public.ops_settings s WHERE s.key = 'whatsapp');
  v_default := CASE WHEN v_email_ok AND v_wa_ok_live THEN ARRAY['email','whatsapp']
                    WHEN v_email_ok THEN ARRAY['email']
                    WHEN v_wa_ok_live OR v_wa_manual THEN ARRAY['whatsapp'] ELSE ARRAY[]::text[] END;
  RETURN jsonb_build_object(
    'record', jsonb_build_object('id', r.id, 'name', r.name, 'stage', r.stage),
    'tokens', k - 'email',
    'to_email', CASE WHEN v_email_ok THEN k->>'email' END,
    'pack', public.setup_pack_row(p) || jsonb_build_object('suggested', p.id = public.setup_pack_for_record(r.id), 'draft_only', v_draft),
    'packs', (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'label', x.label, 'live', x.current_version IS NOT NULL,
                                                  'version', x.current_version, 'suggested', x.id = public.setup_pack_for_record(r.id))
                               ORDER BY x.position) FROM public.setup_packs x WHERE x.archived_at IS NULL),
    'version', w.version,
    'items', public.setup_request_items(r.id, p.id, w.version, NULL, NULL),
    'email', w.email, 'whatsapp', w.whatsapp, 'reminders', w.reminders,
    'channels', jsonb_build_object(
      'email', jsonb_build_object('ok', v_email_ok, 'code', v_email_code, 'why', v_email_why),
      'whatsapp', jsonb_build_object('ok', v_wa_ok_live, 'manual', v_wa_manual, 'code', v_wa_code, 'why', v_wa_why,
                                     'phone', v_phone, 'live', v_live, 'template_state', v_tpl, 'price_usd', v_price)),
    'default_channels', to_jsonb(v_default),
    'open_request', (SELECT public.setup_request_json(t) FROM public.setup_open(r.id) t WHERE t.id IS NOT NULL));
END;
$$;

-- A new request (not yet sent): a copy of the items, a new code. The same send key returns the same request.
CREATE FUNCTION public.setup_request_create(p_record uuid, p_pack uuid, p_off text[], p_on text[], p_channels text[],
                                            p_from text, p_send_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; p public.setup_packs; t public.crm_upload_tokens; v_code text; v_items jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_send_key IS NULL THEN RAISE EXCEPTION 'invalid_send: A send key is needed.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO t FROM public.crm_upload_tokens x WHERE x.send_key = p_send_key;
  IF FOUND THEN
    IF t.record_id <> p_record THEN RAISE EXCEPTION 'invalid_send: That send key belongs to another card.' USING ERRCODE = '22023'; END IF;
    RETURN jsonb_build_object('request', public.setup_request_json(t), 'code', t.link_code, 'url', public.setup_link_url(t.link_code),
                              'existing', true, 'sent', t.sent_at IS NOT NULL, 'sent_via', to_jsonb(t.sent_via),
                              'tokens', public.setup_card_tokens(t.record_id), 'summary', public.setup_summary(t.items, p.icp));
  END IF;
  SELECT * INTO r FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO p FROM public.setup_packs x WHERE x.id = p_pack AND x.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup pack is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF p.current_version IS NULL THEN
    RAISE EXCEPTION 'pack_draft: % is still a draft. Publish it in Work › Settings › Setup packs first.', p.label USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(p_channels), 0) = 0 OR NOT p_channels <@ ARRAY['email','whatsapp']::text[] THEN
    RAISE EXCEPTION 'invalid_send: Pick Email, WhatsApp or both.' USING ERRCODE = '22023';
  END IF;
  v_items := public.setup_request_items(r.id, p.id, p.current_version, p_off, p_on);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) i WHERE COALESCE((i->>'asked')::boolean, true) AND i->>'kind' <> 'pointer') THEN
    RAISE EXCEPTION 'nothing_to_ask: Everything in this pack is already on Mingla.' USING ERRCODE = '22023';
  END IF;
  v_code := public.setup_code_new();
  INSERT INTO public.crm_upload_tokens (token_sha256, record_id, expires_at, items, created_by, kind, pack_id, pack_version, pack_label,
                                        link_code, channels, sender_email, send_key)
  VALUES (encode(extensions.digest(v_code, 'sha256'), 'hex'), r.id, now() + interval '30 days', v_items, v.actor_email, 'setup',
          p.id, p.current_version, p.label, v_code, p_channels, NULLIF(lower(btrim(COALESCE(p_from, ''))), ''), p_send_key)
  RETURNING * INTO t;
  RETURN jsonb_build_object('request', public.setup_request_json(t), 'code', v_code, 'url', public.setup_link_url(v_code),
                            'existing', false, 'sent', false, 'sent_via', '[]'::jsonb,
                            'tokens', public.setup_card_tokens(r.id), 'summary', public.setup_summary(v_items, p.icp));
END;
$$;

-- A channel went (the function sends, then calls this as the service role): History, and the card's older setup link stops.
CREATE FUNCTION public.setup_request_sent(p_request uuid, p_via text, p_email_log uuid DEFAULT NULL, p_thread text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_first boolean;
BEGIN
  IF p_via NOT IN ('email','whatsapp','whatsapp_manual','link') THEN RAISE EXCEPTION 'invalid_send: unknown channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO t FROM public.crm_upload_tokens x WHERE x.id = p_request AND x.kind = 'setup' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: request' USING ERRCODE = 'P0002'; END IF;
  v_first := t.sent_at IS NULL;
  UPDATE public.crm_upload_tokens
     SET sent_at = COALESCE(sent_at, now()),
         sent_via = CASE WHEN p_via = ANY (sent_via) THEN sent_via ELSE sent_via || p_via END,
         email_log_id = COALESCE(p_email_log, email_log_id), gmail_thread_id = COALESCE(p_thread, gmail_thread_id)
   WHERE id = t.id RETURNING * INTO t;
  IF v_first THEN
    UPDATE public.crm_upload_tokens SET revoked_at = now(), revoked_reason = 'A new setup request replaced it.'
     WHERE record_id = t.record_id AND id <> t.id AND revoked_at IS NULL AND (kind = 'what_we_need' OR sent_at IS NOT NULL);
    -- An unsent request from an earlier try is dropped.
    DELETE FROM public.crm_upload_tokens WHERE record_id = t.record_id AND id <> t.id AND kind = 'setup' AND sent_at IS NULL;
  END IF;
  PERFORM public.host_library_note(t.record_id, t.created_by, NULL,
    format('Setup request %s (%s v%s): %s.', CASE WHEN v_first THEN 'sent' ELSE 'also sent' END, t.pack_label, t.pack_version,
           CASE p_via WHEN 'email' THEN 'by email' WHEN 'whatsapp' THEN 'by WhatsApp' WHEN 'whatsapp_manual' THEN 'opened in WhatsApp to send by hand'
                      ELSE 'link copied' END));
  RETURN public.setup_request_json(t);
END;
$$;

-- A new code for the card's newest request (the old link stops at once). Answers are kept.
CREATE FUNCTION public.setup_link_renew(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.crm_upload_tokens; v_code text := public.setup_code_new();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  t := public.setup_latest(p_record);
  IF t.id IS NULL THEN RAISE EXCEPTION 'not_found: There is no setup request on this card yet. Send one first.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.crm_upload_tokens SET token_sha256 = encode(extensions.digest(v_code, 'sha256'), 'hex'), link_code = v_code,
         expires_at = now() + interval '30 days', revoked_at = NULL, revoked_reason = NULL, used_count = 0
   WHERE id = t.id RETURNING * INTO t;
  PERFORM public.host_library_note(t.record_id, v.actor_email, v.via, 'Made a new setup link. The old one stops.');
  RETURN public.setup_request_json(t) || jsonb_build_object('url', public.setup_link_url(v_code));
END;
$$;

-- The Setup strip on the host card.
CREATE FUNCTION public.setup_strip(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; t public.crm_upload_tokens; v_pack uuid; v_apply public.setup_applies;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO r FROM public.crm_records x WHERE x.id = p_record AND x.deleted_at IS NULL AND x.pipeline = 'hosts';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That host card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  t := public.setup_latest(r.id);
  v_pack := public.setup_pack_for_record(r.id);
  SELECT * INTO v_apply FROM public.setup_applies a WHERE a.record_id = r.id ORDER BY a.applied_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'show', t.id IS NOT NULL OR r.stage IN ('demo_held','setup','onboarded'),
    'stage', r.stage,
    'pack', (SELECT jsonb_build_object('id', p.id, 'label', p.label, 'live', p.current_version IS NOT NULL, 'version', p.current_version)
               FROM public.setup_packs p WHERE p.id = v_pack),
    'request', CASE WHEN t.id IS NOT NULL THEN public.setup_request_json(t) END,
    'preview_items', CASE WHEN t.id IS NULL THEN (SELECT jsonb_agg(jsonb_build_object('key', i->>'key', 'label', i->>'label',
                        'section', i->>'section', 'required', (i->>'required')::boolean, 'done', (i->>'done')::boolean,
                        'source_words', CASE WHEN (i->>'done')::boolean THEN 'On Mingla' ELSE 'Waiting' END))
                        FROM jsonb_array_elements(public.setup_request_items(r.id, v_pack,
                               (SELECT COALESCE(p.current_version, (SELECT max(w.version) FROM public.setup_pack_versions w WHERE w.pack_id = p.id))
                                  FROM public.setup_packs p WHERE p.id = v_pack), NULL, NULL)) i
                        WHERE (i->>'asked')::boolean OR (i->>'done')::boolean) END,
    'to_sort', (SELECT jsonb_build_object('count', count(*), 'latest_at', max(f.added_at),
                  'sources', COALESCE(jsonb_agg(DISTINCT f.source), '[]'::jsonb))
                  FROM public.host_files f WHERE f.record_id = r.id AND f.grp = 'to_sort' AND public.host_file_is_live(f)
                   AND f.source IN ('whatsapp_reply','email_reply')),
    'apply', CASE WHEN v_apply.id IS NOT NULL THEN jsonb_build_object('id', v_apply.id, 'applied_at', v_apply.applied_at,
               'fields', to_jsonb(v_apply.fields), 'undone_at', v_apply.undone_at,
               'can_undo', v_apply.undone_at IS NULL AND v_apply.applied_at > now() - interval '24 hours',
               'brand', (SELECT b.name FROM public.brands b WHERE b.id = v_apply.brand_id)) END);
END;
$$;

-- File a reply file against a pack item: it moves to the item's group and ticks the item.
CREATE FUNCTION public.setup_sort_file(p_file uuid, p_item text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; f public.host_files; t public.crm_upload_tokens; v_item jsonb; v_files jsonb; v_group text; v_sub text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_file AND x.archived_at IS NULL AND x.record_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That file is no longer here.' USING ERRCODE = 'P0002'; END IF;
  t := public.setup_latest(f.record_id);
  IF t.id IS NULL THEN RAISE EXCEPTION 'not_found: This card has no setup request.' USING ERRCODE = 'P0002'; END IF;
  SELECT i INTO v_item FROM jsonb_array_elements(t.items) i WHERE i->>'key' = p_item;
  IF v_item IS NULL OR v_item->>'kind' NOT IN ('file','files') THEN
    RAISE EXCEPTION 'invalid_item: Pick one of the pack''s file items.' USING ERRCODE = '22023';
  END IF;
  v_group := COALESCE(v_item->'lands_in'->>'group', 'documents');
  v_sub := CASE WHEN v_group = 'brand_assets' THEN v_item->'lands_in'->>'sub' END;
  UPDATE public.host_files SET grp = v_group, sub_label = v_sub, setup_item_key = p_item WHERE id = f.id;
  v_files := COALESCE(v_item->'files', '[]'::jsonb);
  IF NOT v_files @> jsonb_build_array(f.id::text) THEN v_files := v_files || jsonb_build_array(f.id::text); END IF;
  t := public.setup_item_patch(t.id, p_item, jsonb_build_object('files', v_files,
         'source', CASE WHEN f.source IN ('whatsapp_reply','email_reply') THEN f.source ELSE 'staff' END,
         'at', now(), 'skipped', false, 'asked', true), false);
  PERFORM public.host_library_note(f.record_id, v.actor_email, v.via,
    format('Sorted %s as %s (%s).', f.name, v_item->>'label', public.setup_source_words(f.source)));
  RETURN public.setup_request_json(t);
END;
$$;

-- ───────────────────────────── replies (service role) ─────────────────────────────
-- The card a Gmail reply is about: the setup email's thread first, then the sender against the card's emails. Only a
-- card with an open setup request; anything else keeps attachment names only, as before.
CREATE FUNCTION public.setup_reply_email_match(p_thread text, p_from text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT t.record_id FROM public.crm_upload_tokens t WHERE p_thread IS NOT NULL AND t.gmail_thread_id = p_thread AND t.kind = 'setup'
        AND t.sent_at IS NOT NULL AND t.revoked_at IS NULL AND t.expires_at > now() ORDER BY t.sent_at DESC LIMIT 1),
    (SELECT t.record_id FROM public.crm_upload_tokens t JOIN public.crm_record_identifiers i ON i.record_id = t.record_id
      WHERE i.kind = 'email' AND i.value_key = lower(btrim(COALESCE(p_from, ''))) AND t.kind = 'setup' AND t.sent_at IS NOT NULL
        AND t.revoked_at IS NULL AND t.expires_at > now() ORDER BY t.sent_at DESC LIMIT 1))
$$;

-- A reply file for a card with an open setup request: a To sort row; the caller stores the bytes at the path.
CREATE FUNCTION public.setup_reply_file_prepare(p_record uuid, p_source text, p_name text, p_mime text, p_size bigint,
                                                p_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; v_mime text := lower(split_part(btrim(COALESCE(p_mime, '')), ';', 1)); v_kind text;
        v_name text := public.ops_one_line(p_name); f public.host_files; v_id uuid := gen_random_uuid();
BEGIN
  IF p_source NOT IN ('whatsapp_reply','email_reply') THEN RAISE EXCEPTION 'invalid_source' USING ERRCODE = '22023'; END IF;
  t := public.setup_open(p_record);
  IF t.id IS NULL THEN RETURN NULL; END IF;  -- no open setup request: nothing is kept
  v_kind := public.host_library_kind(v_mime);
  IF v_kind IS NULL OR p_size IS NULL OR p_size < 1 OR p_size > public.host_library_max_bytes(v_kind) THEN RETURN NULL; END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN v_name := CASE v_kind WHEN 'image' THEN 'Photo' ELSE 'File' END; END IF;
  -- The same reply seen twice (a push and a backfill) is kept once.
  IF p_key IS NOT NULL AND (p_key !~ '^[A-Za-z0-9_-]{8,70}$' OR EXISTS (SELECT 1 FROM public.host_files x
       WHERE x.added_by = CASE p_source WHEN 'whatsapp_reply' THEN 'whatsapp-reply@usemingla.com' ELSE 'email-reply@usemingla.com' END
         AND x.request_key = p_key)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.host_files (id, record_id, grp, kind, name, mime, size_bytes, bucket, storage_path, source, upload_token_sha256,
                                 added_by, added_via, request_key)
  VALUES (v_id, p_record, 'to_sort', v_kind, v_name, v_mime, p_size, 'host-library', 'r/' || p_record || '/' || v_id || '/source',
          p_source, t.token_sha256, CASE p_source WHEN 'whatsapp_reply' THEN 'whatsapp-reply@usemingla.com' ELSE 'email-reply@usemingla.com' END,
          p_source, p_key)
  RETURNING * INTO f;
  RETURN jsonb_build_object('file_id', f.id, 'bucket', 'host-library', 'path', f.storage_path, 'record_id', p_record);
END;
$$;

CREATE FUNCTION public.setup_reply_file_done(p_file uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE f public.host_files; v_bytes bigint;
BEGIN
  SELECT * INTO f FROM public.host_files x WHERE x.id = p_file AND x.source IN ('whatsapp_reply','email_reply') AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF f.uploaded_at IS NOT NULL THEN RETURN true; END IF;
  v_bytes := public.host_file_object_bytes(f.bucket, f.storage_path);
  IF v_bytes IS NULL THEN RETURN false; END IF;
  UPDATE public.host_files SET uploaded_at = now(), size_bytes = v_bytes WHERE id = f.id;
  PERFORM public.host_library_note(f.record_id, NULL, 'system',
    format('%s from their %s to sort: %s.', CASE f.kind WHEN 'image' THEN 'A photo' ELSE 'A file' END,
           CASE f.source WHEN 'whatsapp_reply' THEN 'WhatsApp reply' ELSE 'email reply' END, f.name));
  RETURN true;
END;
$$;

-- A stored WhatsApp photo or file (whatsapp_media_set): when its thread's card has an open setup request, a To sort row
-- for the function to copy the bytes into.
CREATE FUNCTION public.setup_reply_whatsapp(p_message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE m public.whatsapp_messages; w public.whatsapp_threads; o record; v_out jsonb;
BEGIN
  SELECT * INTO m FROM public.whatsapp_messages x WHERE x.id = p_message;
  IF NOT FOUND OR m.direction <> 'inbound' OR m.media_path IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.whatsapp_threads x WHERE x.id = m.thread_id;
  IF w.record_id IS NULL THEN RETURN NULL; END IF;
  SELECT (x.metadata->>'mimetype') AS mime, (x.metadata->>'size')::bigint AS size INTO o
    FROM storage.objects x WHERE x.bucket_id = 'whatsapp-media' AND x.name = m.media_path;
  IF o.size IS NULL THEN RETURN NULL; END IF;
  v_out := public.setup_reply_file_prepare(w.record_id, 'whatsapp_reply',
             COALESCE(NULLIF(btrim(COALESCE(m.body, '')), ''), CASE m.kind WHEN 'image' THEN 'WhatsApp photo' ELSE 'WhatsApp file' END)
               || CASE WHEN m.kind = 'image' AND m.body IS NULL THEN to_char(m.occurred_at, ' YYYY-MM-DD HH24.MI') ELSE '' END,
             o.mime, o.size, 'wa_' || replace(m.id::text, '-', ''));
  IF v_out IS NULL THEN RETURN NULL; END IF;
  RETURN v_out || jsonb_build_object('from_bucket', 'whatsapp-media', 'from_path', m.media_path);
END;
$$;

-- ───────────────────────────── review and apply (staff) ─────────────────────────────
CREATE FUNCTION public.setup_answer_text(p_item jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_item->'value' IS NULL OR p_item->'value' = 'null'::jsonb THEN NULL
    WHEN p_item->>'kind' = 'hours' THEN (SELECT string_agg((ARRAY['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])[(d->>'d')::int + 1] || ' ' || (d->>'open') || '–' || (d->>'close'), ', ' ORDER BY (d->>'d')::int)
                                           FROM jsonb_array_elements(p_item->'value'->'days') d)
    WHEN p_item->>'kind' = 'rows' THEN CASE WHEN COALESCE((p_item->'value'->>'none')::boolean, false) THEN COALESCE(p_item->'options'->>'none_label', 'None')
                                       ELSE (SELECT string_agg((SELECT string_agg(COALESCE(c->>'label', c->>'key') || ' ' || (r->>(c->>'key')), ', ' ORDER BY cn)
                                                                  FROM jsonb_array_elements(COALESCE(p_item->'options'->'columns', '[]'::jsonb)) WITH ORDINALITY AS y(c, cn)
                                                                 WHERE r ? (c->>'key')), '; ' ORDER BY rn)
                                               FROM jsonb_array_elements(p_item->'value') WITH ORDINALITY AS z(r, rn)) END
    WHEN p_item->>'kind' = 'money' THEN concat_ws(' ', p_item->'value'->>'currency', p_item->'value'->>'amount', p_item->'value'->>'note')
    WHEN p_item->>'kind' = 'address' THEN p_item->'value'->>'text'
    WHEN p_item->>'kind' = 'datetime' THEN to_char((p_item->>'value')::timestamp, 'Dy DD Mon YYYY, HH24:MI')
    WHEN p_item->>'kind' = 'date' THEN to_char((p_item->>'value')::date, 'Dy DD Mon YYYY')
    WHEN p_item->>'kind' = 'multi' THEN (SELECT string_agg(x #>> '{}', ', ') FROM jsonb_array_elements(p_item->'value') x)
    ELSE p_item->'value' #>> '{}' END
$$;

-- The brand fields a request can change, now → new, with the default tick (on when the brand field is empty).
CREATE FUNCTION public.setup_review_get(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.crm_upload_tokens; b public.brands; v_brand uuid; v_tag text; v_bio text; v_changes jsonb := '[]'::jsonb;
        i jsonb; v_now text; v_new text; v_file uuid; v_brief jsonb := '[]'::jsonb; v_target text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  t := public.setup_latest(p_record);
  IF t.id IS NULL THEN RAISE EXCEPTION 'not_found: There is no setup request on this card yet.' USING ERRCODE = 'P0002'; END IF;
  v_brand := public.setup_main_brand(p_record);
  SELECT * INTO b FROM public.brands x WHERE x.id = v_brand AND x.deleted_at IS NULL;
  IF position(E'\n\n' IN COALESCE(b.description, '')) > 0 THEN
    v_tag := split_part(b.description, E'\n\n', 1); v_bio := substr(b.description, char_length(v_tag) + 3);
  ELSE v_bio := NULLIF(b.description, ''); END IF;
  FOR i IN SELECT x FROM jsonb_array_elements(t.items) x WHERE COALESCE((x->>'done')::boolean, false) AND x->>'source' IS DISTINCT FROM 'on_mingla' LOOP
    v_target := i->'lands_in'->>'apply';
    v_file := NULL;
    IF i->>'kind' IN ('file','files') THEN
      SELECT f.id INTO v_file FROM public.host_files f
       WHERE f.id::text IN (SELECT jsonb_array_elements_text(COALESCE(i->'files', '[]'::jsonb))) AND f.archived_at IS NULL
       ORDER BY f.added_at DESC LIMIT 1;
      v_new := CASE WHEN i->>'kind' = 'files' AND jsonb_array_length(COALESCE(i->'files', '[]'::jsonb)) > 1
                    THEN jsonb_array_length(i->'files') || ' files (Library)'
                    ELSE (SELECT f.name FROM public.host_files f WHERE f.id = v_file) END;
    ELSE
      v_new := public.setup_answer_text(i);
    END IF;
    IF v_target IN ('name','logo','cover','tagline','bio','address','hours','contact_email','contact_phone','links') AND b.id IS NOT NULL THEN
      v_now := CASE v_target
        WHEN 'name' THEN b.name
        WHEN 'logo' THEN CASE WHEN b.profile_photo_url IS NOT NULL THEN 'A logo' END
        WHEN 'cover' THEN CASE WHEN b.cover_media_url IS NOT NULL THEN 'A cover' END
        WHEN 'tagline' THEN NULLIF(v_tag, '')
        WHEN 'bio' THEN NULLIF(v_bio, '')
        WHEN 'address' THEN NULLIF(b.address, '')
        WHEN 'hours' THEN (SELECT string_agg((ARRAY['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])[h.weekday + 1] || ' ' || to_char(h.open_time, 'HH24:MI') || '–' || to_char(h.close_time, 'HH24:MI'), ', ' ORDER BY h.weekday)
                             FROM public.brand_hours h WHERE h.brand_id = b.id AND h.venue_id IS NULL AND NOT h.is_closed AND h.open_time IS NOT NULL)
        WHEN 'contact_email' THEN NULLIF(b.contact_email, '')
        WHEN 'contact_phone' THEN NULLIF(b.contact_phone, '')
        WHEN 'links' THEN NULLIF((SELECT string_agg(value #>> '{}', ', ') FROM jsonb_each(b.social_links)), '') END;
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', v_target, 'item', i->>'key', 'label', i->>'label', 'kind', i->>'kind', 'now', v_now, 'new', v_new,
        'value', i->'value', 'file_id', v_file, 'source', i->>'source', 'editable', i->>'kind' IN ('text','long_text','address'),
        'tick', v_now IS NULL, 'overwrites', v_now IS NOT NULL));
    ELSE
      v_brief := v_brief || jsonb_build_array(jsonb_build_object('item', i->>'key', 'label', i->>'label', 'text', v_new,
                   'section', i->>'section', 'files', COALESCE(jsonb_array_length(i->'files'), 0)));
    END IF;
  END LOOP;
  RETURN jsonb_build_object(
    'request', public.setup_request_json(t),
    'brand', CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug) END,
    'changes', v_changes, 'brief', v_brief,
    'answered_by', NULLIF(public.setup_card_tokens(p_record)->>'first_name', ''),
    'last_apply', (SELECT jsonb_build_object('id', a.id, 'applied_at', a.applied_at, 'fields', to_jsonb(a.fields), 'undone_at', a.undone_at,
                     'can_undo', a.undone_at IS NULL AND a.applied_at > now() - interval '24 hours', 'applied_by_name', public.ops_name(a.applied_by))
                     FROM public.setup_applies a WHERE a.record_id = p_record ORDER BY a.applied_at DESC LIMIT 1));
END;
$$;

-- A brand's values for some fields (the undo copy).
CREATE FUNCTION public.setup_brand_values(p_brand uuid, p_fields text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'name', b.name, 'description', b.description, 'address', b.address, 'contact_email', b.contact_email,
    'contact_phone', b.contact_phone, 'social_links', b.social_links, 'profile_photo_url', b.profile_photo_url,
    'profile_photo_type', b.profile_photo_type, 'cover_media_url', b.cover_media_url, 'cover_media_type', b.cover_media_type,
    'hours', CASE WHEN 'hours' = ANY (p_fields) THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'open_time', h.open_time,
               'close_time', h.close_time, 'is_closed', h.is_closed) ORDER BY h.weekday), '[]'::jsonb)
               FROM public.brand_hours h WHERE h.brand_id = b.id AND h.venue_id IS NULL) END)
  FROM public.brands b WHERE b.id = p_brand
$$;

-- Writes the ticked fields to the card's main brand. p_changes: [{field, value}] where value is the (edited) text, the
-- hours object, the links rows, or for logo/cover {url, type} (the function copied the library file into the brand's
-- public image bucket first). Keeps the old values for 24 hours.
CREATE FUNCTION public.setup_apply(p_record uuid, p_changes jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; t public.crm_upload_tokens; b public.brands; e jsonb; v_fields text[] := ARRAY[]::text[]; v_before jsonb;
        v_tag text; v_bio text; v_text text; v_id uuid; v_links jsonb; r jsonb; v_url text; v_net text; d jsonb; v_brief jsonb;
        k jsonb; v_alert uuid; v_owner text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  t := public.setup_latest(p_record);
  IF t.id IS NULL THEN RAISE EXCEPTION 'not_found: There is no setup request on this card yet.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO b FROM public.brands x WHERE x.id = public.setup_main_brand(p_record) AND x.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_brand: Link this card to its brand first (Brands tab), then apply.' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(p_changes) <> 'array' THEN RAISE EXCEPTION 'invalid_apply: Pick what to apply.' USING ERRCODE = '22023'; END IF;
  SELECT array_agg(DISTINCT x->>'field') INTO v_fields FROM jsonb_array_elements(p_changes) x;
  v_fields := COALESCE(v_fields, ARRAY[]::text[]);
  IF NOT v_fields <@ ARRAY['name','logo','cover','tagline','bio','address','hours','contact_email','contact_phone','links'] THEN
    RAISE EXCEPTION 'invalid_apply: One of the fields can''t be applied.' USING ERRCODE = '22023';
  END IF;
  v_before := public.setup_brand_values(b.id, v_fields);
  IF position(E'\n\n' IN COALESCE(b.description, '')) > 0 THEN
    v_tag := split_part(b.description, E'\n\n', 1); v_bio := substr(b.description, char_length(v_tag) + 3);
  ELSE v_tag := NULL; v_bio := NULLIF(b.description, ''); END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_changes) x LOOP
    v_text := btrim(COALESCE(CASE WHEN jsonb_typeof(e->'value') = 'string' THEN e->>'value'
                                  WHEN jsonb_typeof(e->'value') = 'object' AND e->'value' ? 'text' THEN e->'value'->>'text' END, ''));
    CASE e->>'field'
      WHEN 'name' THEN
        IF char_length(v_text) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'invalid_apply: The name needs 1 to 80 characters.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET name = v_text WHERE id = b.id;  -- the slug stays (frozen at creation)
      WHEN 'tagline' THEN
        IF char_length(v_text) > 80 THEN RAISE EXCEPTION 'invalid_apply: Keep the tagline to 80 characters.' USING ERRCODE = '22023'; END IF;
        v_tag := NULLIF(v_text, '');
      WHEN 'bio' THEN
        IF char_length(v_text) > 2000 THEN RAISE EXCEPTION 'invalid_apply: Keep the about to 2,000 characters.' USING ERRCODE = '22023'; END IF;
        v_bio := NULLIF(v_text, '');
      WHEN 'address' THEN
        IF char_length(v_text) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'invalid_apply: Add the address.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET address = v_text WHERE id = b.id;
      WHEN 'contact_email' THEN
        IF v_text !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' THEN RAISE EXCEPTION 'invalid_apply: That email doesn''t look right.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET contact_email = lower(v_text) WHERE id = b.id;
      WHEN 'contact_phone' THEN
        IF v_text !~ '^\+?[0-9 ()-]{6,24}$' THEN RAISE EXCEPTION 'invalid_apply: That phone number doesn''t look right.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET contact_phone = v_text WHERE id = b.id;
      WHEN 'hours' THEN
        IF jsonb_typeof(e->'value'->'days') <> 'array' THEN RAISE EXCEPTION 'invalid_apply: Pick the hours.' USING ERRCODE = '22023'; END IF;
        DELETE FROM public.brand_hours WHERE brand_id = b.id AND venue_id IS NULL;
        FOR d IN SELECT x FROM generate_series(0, 6) g, LATERAL (SELECT COALESCE(
                   (SELECT y FROM jsonb_array_elements(e->'value'->'days') y WHERE (y->>'d')::int = g LIMIT 1),
                   jsonb_build_object('d', g, 'closed', true)) AS x) s LOOP
          INSERT INTO public.brand_hours (brand_id, weekday, open_time, close_time, is_closed)
          VALUES (b.id, (d->>'d')::smallint, CASE WHEN d ? 'open' THEN (d->>'open')::time END,
                  CASE WHEN d ? 'close' THEN (d->>'close')::time END, COALESCE((d->>'closed')::boolean, false));
        END LOOP;
      WHEN 'links' THEN
        v_links := b.social_links;
        FOR r IN SELECT x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e->'value') = 'array' THEN e->'value' ELSE '[]'::jsonb END) x LOOP
          v_url := btrim(COALESCE(r->>'url', ''));
          IF v_url = '' THEN CONTINUE; END IF;
          IF v_url !~* '^https?://' THEN v_url := 'https://' || v_url; END IF;
          v_net := CASE WHEN v_url ~* 'instagram\.com' THEN 'instagram' WHEN v_url ~* 'tiktok\.com' THEN 'tiktok'
                        WHEN v_url ~* '(//|\.)(x|twitter)\.com' THEN 'x' WHEN v_url ~* 'facebook\.com' THEN 'facebook'
                        WHEN v_url ~* 'youtube\.com|youtu\.be' THEN 'youtube' WHEN v_url ~* 'linkedin\.com' THEN 'linkedin'
                        WHEN v_url ~* 'threads\.net' THEN 'threads' ELSE 'website' END;
          v_links := v_links || jsonb_build_object(v_net, left(v_url, 500));
        END LOOP;
        UPDATE public.brands SET social_links = v_links WHERE id = b.id;
      WHEN 'logo' THEN
        IF COALESCE(e->'value'->>'url', '') !~ '^https?://[^[:space:]]+$' THEN RAISE EXCEPTION 'invalid_apply: The logo didn''t copy. Try again.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET profile_photo_url = e->'value'->>'url', profile_photo_type = 'image' WHERE id = b.id;
      WHEN 'cover' THEN
        IF COALESCE(e->'value'->>'url', '') !~ '^https?://[^[:space:]]+$' THEN RAISE EXCEPTION 'invalid_apply: The cover didn''t copy. Try again.' USING ERRCODE = '22023'; END IF;
        UPDATE public.brands SET cover_media_url = e->'value'->>'url',
               cover_media_type = CASE WHEN e->'value'->>'type' = 'video' THEN 'video' ELSE 'image' END WHERE id = b.id;
    END CASE;
  END LOOP;
  IF 'tagline' = ANY (v_fields) OR 'bio' = ANY (v_fields) THEN
    UPDATE public.brands SET description = NULLIF(concat_ws(E'\n\n', NULLIF(v_tag, ''), NULLIF(v_bio, '')), '') WHERE id = b.id;
  END IF;
  UPDATE public.brands SET updated_at = now() WHERE id = b.id;
  INSERT INTO public.setup_applies (record_id, brand_id, request_id, fields, before, after, applied_by)
  VALUES (p_record, b.id, t.id, v_fields, v_before, public.setup_brand_values(b.id, v_fields), v.actor_email)
  RETURNING id INTO v_id;
  UPDATE public.crm_upload_tokens SET reviewed_at = now() WHERE id = t.id;
  UPDATE public.crm_alerts a SET cleared_at = clock_timestamp(), cleared_by = v.actor_email, clear_reason = 'Applied to the brand page.'
   WHERE a.dedupe_key = 'setup_review:' || t.id AND a.cleared_at IS NULL;
  PERFORM public.host_library_note(p_record, v.actor_email, v.via,
    format('Applied %s setup answer%s to %s''s page: %s.', cardinality(v_fields), CASE WHEN cardinality(v_fields) = 1 THEN '' ELSE 's' END,
           b.name, array_to_string(v_fields, ', ')));
  -- The offering answers become the build brief on "Build the first offering" in Next up.
  v_brief := (public.setup_review_get(p_record))->'brief';
  IF jsonb_array_length(v_brief) > 0 THEN
    k := public.setup_card_tokens(p_record);
    v_alert := public.crm_4847_alert_raise(p_record, 'hosts', 'task', left('Build the first offering: ' || COALESCE(NULLIF(k->>'business', ''), b.name), 200),
                 now() + interval '72 hours', 'setup_build:' || t.id,
                 jsonb_build_object('verb', 'open', 'source', 'setup_request', 'request_id', t.id, 'brief', v_brief));
    IF v_alert IS NOT NULL THEN
      SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = p_record ORDER BY o.is_main DESC, o.added_at LIMIT 1;
      IF v_owner IS NOT NULL THEN
        PERFORM public.crm_4847_alert_notify(v_alert, ARRAY[v_owner], 'Build the first offering: ' || b.name, 'The build brief from their setup answers is on the task.');
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('apply_id', v_id, 'fields', to_jsonb(v_fields), 'brand', b.name);
END;
$$;

CREATE FUNCTION public.setup_apply_undo(p_apply uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; a public.setup_applies; o jsonb; h jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO a FROM public.setup_applies x WHERE x.id = p_apply FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That apply is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF a.undone_at IS NOT NULL THEN RAISE EXCEPTION 'already_undone: That apply was already undone.' USING ERRCODE = '22023'; END IF;
  IF a.applied_at <= now() - interval '24 hours' THEN RAISE EXCEPTION 'too_late: Undo works for 24 hours after applying.' USING ERRCODE = '22023'; END IF;
  o := a.before;
  UPDATE public.brands SET
    name = CASE WHEN 'name' = ANY (a.fields) THEN o->>'name' ELSE name END,
    description = CASE WHEN 'tagline' = ANY (a.fields) OR 'bio' = ANY (a.fields) THEN o->>'description' ELSE description END,
    address = CASE WHEN 'address' = ANY (a.fields) THEN o->>'address' ELSE address END,
    contact_email = CASE WHEN 'contact_email' = ANY (a.fields) THEN o->>'contact_email' ELSE contact_email END,
    contact_phone = CASE WHEN 'contact_phone' = ANY (a.fields) THEN o->>'contact_phone' ELSE contact_phone END,
    social_links = CASE WHEN 'links' = ANY (a.fields) THEN COALESCE(o->'social_links', '{}'::jsonb) ELSE social_links END,
    profile_photo_url = CASE WHEN 'logo' = ANY (a.fields) THEN o->>'profile_photo_url' ELSE profile_photo_url END,
    profile_photo_type = CASE WHEN 'logo' = ANY (a.fields) THEN o->>'profile_photo_type' ELSE profile_photo_type END,
    cover_media_url = CASE WHEN 'cover' = ANY (a.fields) THEN o->>'cover_media_url' ELSE cover_media_url END,
    cover_media_type = CASE WHEN 'cover' = ANY (a.fields) THEN o->>'cover_media_type' ELSE cover_media_type END,
    updated_at = now()
   WHERE id = a.brand_id;
  IF 'hours' = ANY (a.fields) THEN
    DELETE FROM public.brand_hours WHERE brand_id = a.brand_id AND venue_id IS NULL;
    FOR h IN SELECT x FROM jsonb_array_elements(COALESCE(o->'hours', '[]'::jsonb)) x LOOP
      INSERT INTO public.brand_hours (brand_id, weekday, open_time, close_time, is_closed)
      VALUES (a.brand_id, (h->>'weekday')::smallint, (h->>'open_time')::time, (h->>'close_time')::time, COALESCE((h->>'is_closed')::boolean, false));
    END LOOP;
  END IF;
  UPDATE public.setup_applies SET undone_at = now(), undone_by = v.actor_email WHERE id = a.id;
  PERFORM public.host_library_note(a.record_id, v.actor_email, v.via,
    format('Undid the setup apply on %s''s page: %s.', (SELECT b.name FROM public.brands b WHERE b.id = a.brand_id), array_to_string(a.fields, ', ')));
  RETURN jsonb_build_object('apply_id', a.id, 'undone', true);
END;
$$;

-- ───────────────────────────── reminders (service role) ─────────────────────────────
-- Claims every reminder due now (at most once: reminders_sent moves first), raises the day-10 call task and the
-- 3-days-before-expiry task. The function sends what it returns and reports each with setup_reminder_done.
CREATE FUNCTION public.setup_sweep_claim(p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens; w public.setup_pack_versions; v_day integer; c jsonb; v_out jsonb := '[]'::jsonb; k jsonb;
        v_calls integer := 0; v_exp integer := 0; v_owner text; v_alert uuid; v_heard boolean; v_stopped integer := 0;
BEGIN
  FOR t IN SELECT x.* FROM public.crm_upload_tokens x
            WHERE x.kind = 'setup' AND x.sent_at IS NOT NULL AND x.revoked_at IS NULL AND x.finished_at IS NULL AND x.expires_at > p_now
            ORDER BY x.sent_at FOR UPDATE SKIP LOCKED LOOP
    SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = t.pack_id AND x.version = t.pack_version;
    k := public.setup_card_tokens(t.record_id);
    SELECT o.owner_email INTO v_owner FROM public.crm_record_owners o WHERE o.record_id = t.record_id ORDER BY o.is_main DESC, o.added_at LIMIT 1;
    v_heard := public.setup_heard_since(t.record_id, t.sent_at);
    -- The call task (day 10 by default), unless they answered.
    IF t.call_task_at IS NULL AND (w.reminders->>'call_day') IS NOT NULL AND p_now >= t.sent_at + make_interval(days => (w.reminders->>'call_day')::integer)
       AND NOT v_heard THEN
      v_alert := public.crm_4847_alert_raise(t.record_id, 'hosts', 'task',
                   left('Call ' || COALESCE(NULLIF(k->>'first_name', ''), 'them') || ' about setup', 200), p_now + interval '24 hours',
                   'setup_call:' || t.id, jsonb_build_object('verb', 'call', 'source', 'setup_request', 'request_id', t.id));
      UPDATE public.crm_upload_tokens SET call_task_at = p_now WHERE id = t.id;
      IF v_alert IS NOT NULL THEN
        v_calls := v_calls + 1;
        PERFORM public.host_library_note(t.record_id, NULL, 'system', 'Setup not finished after ' || (w.reminders->>'call_day') || ' days: a call task is in Next up.');
      END IF;
    END IF;
    -- Three days before the link expires: a task for the owner, never an automatic resend.
    IF t.expiry_task_at IS NULL AND t.expires_at <= p_now + interval '3 days' THEN
      v_alert := public.crm_4847_alert_raise(t.record_id, 'hosts', 'task',
                   left('Setup link for ' || COALESCE(NULLIF(k->>'business', ''), 'this host') || ' expires in 3 days', 200), t.expires_at,
                   'setup_expiry:' || t.id || ':' || to_char(t.expires_at, 'YYYYMMDD'), jsonb_build_object('verb', 'open', 'source', 'setup_request'));
      UPDATE public.crm_upload_tokens SET expiry_task_at = p_now WHERE id = t.id;
      IF v_alert IS NOT NULL THEN v_exp := v_exp + 1; END IF;
    END IF;
    -- Reminders stop on a reply or a logged call where they were reached.
    IF v_heard THEN
      IF t.reminders_sent < jsonb_array_length(COALESCE(w.reminders->'days', '[]'::jsonb)) THEN v_stopped := v_stopped + 1; END IF;
      CONTINUE;
    END IF;
    v_day := (w.reminders->'days'->>t.reminders_sent)::integer;
    IF v_day IS NULL OR p_now < t.sent_at + make_interval(days => v_day) THEN CONTINUE; END IF;
    c := public.setup_counts(t.items);
    -- Only when the page was not opened, or is under half done.
    IF t.first_opened_at IS NOT NULL AND (c->>'total')::integer > 0 AND (c->>'done')::numeric / (c->>'total')::numeric >= 0.5 THEN
      UPDATE public.crm_upload_tokens SET reminders_sent = reminders_sent + 1 WHERE id = t.id;
      CONTINUE;
    END IF;
    UPDATE public.crm_upload_tokens SET reminders_sent = reminders_sent + 1, last_reminder_at = p_now WHERE id = t.id;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'request_id', t.id, 'record_id', t.record_id, 'n', t.reminders_sent + 1, 'day', v_day,
      'channels', to_jsonb(t.channels), 'sender_email', t.sender_email, 'code', t.link_code, 'url', public.setup_link_url(t.link_code),
      'tokens', k, 'to_email', NULLIF(k->>'email', ''), 'reminder', w.reminder, 'whatsapp', w.whatsapp,
      'summary', public.setup_summary(t.items, (SELECT p.icp FROM public.setup_packs p WHERE p.id = t.pack_id)),
      'wa_e164', (SELECT i.value_key FROM public.crm_record_identifiers i WHERE i.record_id = t.record_id AND i.kind = 'phone' AND i.status = 'ok'
                   ORDER BY i.created_at, i.id LIMIT 1),
      'whatsapp_live', COALESCE((SELECT (s.value->>'inbox_live')::boolean FROM public.ops_settings s WHERE s.key = 'whatsapp'), false)
                       AND public.setup_template_state(COALESCE(w.whatsapp->>'reminder_template', 'mingla_setup_reminder')) = 'approved',
      'contact_rule', (SELECT r.contact_rule FROM public.crm_records r WHERE r.id = t.record_id)));
  END LOOP;
  RETURN jsonb_build_object('reminders', v_out, 'call_tasks', v_calls, 'expiry_tasks', v_exp, 'stopped', v_stopped);
END;
$$;

CREATE FUNCTION public.setup_reminder_done(p_request uuid, p_n integer, p_via text[], p_error text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE t public.crm_upload_tokens;
BEGIN
  SELECT * INTO t FROM public.crm_upload_tokens x WHERE x.id = p_request;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM public.host_library_note(t.record_id, NULL, 'system',
    CASE WHEN COALESCE(cardinality(p_via), 0) > 0
         THEN format('Setup reminder %s sent: %s.', p_n, array_to_string(ARRAY(SELECT CASE x WHEN 'email' THEN 'by email' ELSE 'by WhatsApp' END FROM unnest(p_via) x), ' and '))
         ELSE format('Setup reminder %s not sent: %s', p_n, left(COALESCE(p_error, 'no channel could send it.'), 200)) END);
END;
$$;

-- ───────────────────────────── the library shows a file's setup item ─────────────────────────────
-- Copied from 20290115094847_issue_4847_m30_host_library.sql; #4847 M33: a file filed against a setup item says so.
CREATE OR REPLACE FUNCTION public.host_file_used_on(f public.host_files) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN f.setup_item_key IS NOT NULL THEN
    jsonb_build_array(jsonb_build_object('kind', 'setup', 'words',
      'From setup: ' || COALESCE((SELECT i.label FROM public.setup_items i WHERE i.key = f.setup_item_key), f.setup_item_key)))
  ELSE '[]'::jsonb END
$$;

-- ───────────────────────────── grants ─────────────────────────────
DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.setup_code_new()', 'public.setup_main_brand(uuid)', 'public.setup_card_tokens(uuid)', 'public.setup_auto_done(uuid,text)',
    'public.setup_item_filled(jsonb)', 'public.setup_counts(jsonb)', 'public.setup_latest(uuid)', 'public.setup_open(uuid)',
    'public.setup_state(public.crm_upload_tokens)', 'public.setup_heard_since(uuid,timestamptz)', 'public.setup_summary(jsonb,text)',
    'public.setup_request_items(uuid,uuid,integer,text[],text[])', 'public.setup_page_view(public.crm_upload_tokens)',
    'public.setup_request_json(public.crm_upload_tokens)', 'public.setup_check_complete(uuid)',
    'public.setup_item_patch(uuid,text,jsonb,boolean)', 'public.setup_by_hash(text)', 'public.setup_answer_check(jsonb,jsonb)',
    'public.setup_answer(text,text,jsonb)', 'public.setup_skip(text,text,boolean)',
    'public.setup_file_add(text,text,text,text,bigint,boolean)', 'public.setup_file_done(text,text,uuid)',
    'public.setup_file_remove(text,text,uuid)', 'public.setup_finish(text)', 'public.setup_page_thumbs(text)',
    'public.setup_request_sent(uuid,text,uuid,text)', 'public.setup_reply_email_match(text,text)',
    'public.setup_reply_file_prepare(uuid,text,text,text,bigint,text)', 'public.setup_reply_file_done(uuid)',
    'public.setup_reply_whatsapp(uuid)', 'public.setup_answer_text(jsonb)', 'public.setup_brand_values(uuid,text[])',
    'public.setup_sweep_claim(timestamptz)', 'public.setup_reminder_done(uuid,integer,text[],text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.setup_link_url(text)', 'public.setup_section_words(text,text)', 'public.setup_source_words(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.setup_send_prepare(uuid,uuid)', 'public.setup_request_create(uuid,uuid,text[],text[],text[],text,uuid)',
    'public.setup_link_renew(uuid)', 'public.setup_strip(uuid)', 'public.setup_sort_file(uuid,text)',
    'public.setup_review_get(uuid)', 'public.setup_apply(uuid,jsonb)', 'public.setup_apply_undo(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;
-- crm_4847_upload_token and crm_upload_get keep their grants (service_role only); host_file_used_on
-- keeps M30's (service_role only).

COMMIT;
