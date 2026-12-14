-- #4847 M18 (P7): the Review queue (S41) and the one-off data moves (Spec 7/8 §6).
--
-- Seth, 10 Dec 2026: no automatic stage mapping. M3 put every existing card into Needs review with its
-- old stage kept (crm_record_pipelines.legacy_stage). This migration moves NO card. It adds what a
-- person uses to move each one, on evidence, with undo:
--
--   crm_review_queue(batch, show, evidence, offset, limit)   batches with done of total (read live, never
--                                                            hard-coded), rows with evidence by kind and
--                                                            the suggested stage
--   crm_review_card(record, pipeline)                        one card: evidence items, suggestion, and
--                                                            every stage with ok / what is missing
--   crm_review_confirm(record, pipeline, stage, evidence, reason)
--                                                            a PERSON sets the stage; the proof is checked
--                                                            from New lead (never from the old stage)
--   crm_review_confirm_bulk(ids, pipeline, stage, reason)    up to 25 cards with no evidence, each to its
--                                                            own suggestion (New lead, or Lost stays Lost)
--   crm_review_undo(record, pipeline, reason)                puts the old stage back (Needs review again)
--   crm_review_undo_batch(batch, since, expected, reason)    admins; typed count, or a preview with NULL
--   crm_4847_move_demo_cards(dry_run)                        the open demo Work cards made by Mingla become
--                                                            the host card's demo steps and close as
--                                                            "moved to the card"; older linked bookings
--                                                            get their demo steps; admins
--   crm_4847_match_leads(dry_run)                            Leads matched into cards by email (and the
--                                                            booking's phone); none: a New lead card;
--                                                            several: listed to link by hand; admins
--   crm_4847_lead_link(lead, record, reason)                 a person links an unclear lead
--   crm_4847_move_runs() / crm_4847_move_undo(run, reason)   the runs, and undo (cards reopen, made cards
--                                                            are archived, links come off, steps clear)
--
-- The notes the review and the moves write carry via 'data_move', so they never count as evidence.
-- Review moves start no automation (the audit row says automations skipped, as crm_record_move_stage's
-- p_skip_automations does), so moving today's cards sends nothing to hosts.
--
-- MINGLA-INVARIANT: I-CRM-REVIEW-PERSON-ONLY | issue #4847 | crm_review_confirm, its bulk form and both
--   undos refuse an agent caller (via claude or codex); agents may read the queue and its suggestions.
--   Test: issue_4847_review.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-CRM-REVIEW-PROOF-FROM-NEW-LEAD | issue #4847 | a review confirm checks the target
--   stage's proof as if the card were at New lead, so an old stage never stands in for proof.
--   Test: issue_4847_review.implementor.pg17.test.sql.
--
-- Rollback: DROP the functions and tables created here; re-run crm_4847_stage_check,
-- crm_4847_stage_proof_guard and crm_record_pipelines_json from 20290114034847 / 20290114044847,
-- crm_4571_stage_move_ok from 20281130044571 (its #4571 final form) and crm_history from
-- 20290114164847. Undo every move run first (crm_4847_move_undo) if any ran.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The restore flag: only crm_review_undo puts a card back into its old stage
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_review_restore(p_on boolean) RETURNS void
LANGUAGE sql SET search_path = ''
AS $$ SELECT pg_catalog.set_config('mingla.crm4847_review_restore', CASE WHEN p_on THEN 'on' ELSE 'off' END, true) $$;
REVOKE ALL ON FUNCTION public.crm_4847_review_restore(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_restore(boolean) TO service_role;

CREATE FUNCTION public.crm_4847_restoring() RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT COALESCE(pg_catalog.current_setting('mingla.crm4847_review_restore', true), '') = 'on' $$;
REVOKE ALL ON FUNCTION public.crm_4847_restoring() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_restoring() TO service_role;

-- Copied from 20290114034847_issue_4847_m2_stages_table.sql; #4847 M18: an undo of a review may put a
-- card back into its old (legacy) stage.
CREATE OR REPLACE FUNCTION public.crm_4847_stage_check(p_pipeline text, p_from text, p_to text, p_new_row boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE s public.crm_stages; v_list text; v_shown text;
BEGIN
  SELECT * INTO s FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = p_to;
  IF NOT FOUND OR s.kind = 'derived' THEN
    SELECT string_agg(x.id, ', ' ORDER BY x.position) INTO v_list FROM public.crm_stages x
     WHERE x.pipeline = p_pipeline AND x.status = 'active';
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage of %s. Use one of: %s.', COALESCE(p_to, 'nothing'), p_pipeline, COALESCE(v_list, 'none'))
      USING ERRCODE = '23514';
  END IF;
  IF p_from IS NOT DISTINCT FROM p_to THEN RETURN; END IF;
  IF s.status = 'retired' THEN
    RAISE EXCEPTION '%', format('stage_retired: %s is no longer a stage. Pick another.', s.label) USING ERRCODE = '22023';
  END IF;
  -- #4847 gate for INVARIANT crm-legacy-stage-no-entry: no card MOVES into a
  -- legacy stage. A row written whole (an import or a restore of an old card)
  -- may carry one, and so may the undo of a review (#4847 M18).
  IF s.status = 'legacy' AND NOT p_new_row AND NOT public.crm_4847_restoring() THEN
    SELECT x.label INTO v_shown FROM public.crm_stages x WHERE x.pipeline = p_pipeline AND x.id = s.shown_in;
    RAISE EXCEPTION '%', format('legacy_stage: %s is kept only for cards that were already there. Move the card to %s or another stage.', s.label, COALESCE(v_shown, 'another stage'))
      USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Copied from 20290114034847_issue_4847_m2_stages_table.sql; #4847 M18: the undo of a review puts the
-- old stage back without asking for proof (it is where the card already was).
CREATE OR REPLACE FUNCTION public.crm_4847_stage_proof_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_missing text;
BEGIN
  IF NEW.stage IS NOT DISTINCT FROM OLD.stage OR NEW.pipeline IS DISTINCT FROM OLD.pipeline THEN
    RETURN NEW;
  END IF;
  IF public.crm_4847_restoring() THEN RETURN NEW; END IF;      -- #4847 M18
  v_missing := public.crm_stage_proof_missing(NEW.id, NEW.pipeline, OLD.stage, NEW.stage);
  IF v_missing IS NOT NULL THEN
    PERFORM public.crm_4847_proof_refusal(NEW.pipeline, NEW.stage, v_missing);
  END IF;
  RETURN NEW;
END;
$$;

-- Copied from 20281130044571_issue_4571_w4_demo_bookings_stage_rule.sql (its #4571 final form); #4847 M18:
-- the undo of a review puts back a grandfathered card (its exemption is restored first). The guard's own
-- body, crm_4571_demo_stage_guard, is unchanged.
CREATE OR REPLACE FUNCTION public.crm_4571_stage_move_ok(p_record_id uuid, p_pipeline text, p_from text, p_to text, p_exempt_at timestamp with time zone, p_brand_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_pipeline IS DISTINCT FROM 'hosts' THEN true
    WHEN p_to IS NULL OR p_to NOT IN ('meeting', 'onboarded', 'live') THEN true
    WHEN p_from IS NOT DISTINCT FROM p_to THEN true
    -- #4847 M18: a review undo returns a grandfathered card to where it was.
    WHEN p_exempt_at IS NOT NULL AND public.crm_4847_restoring() THEN true
    -- Grandfathered and still in the band.
    WHEN p_exempt_at IS NOT NULL AND p_from IN ('meeting', 'onboarded', 'live') THEN true
    WHEN public.crm_record_has_demo(p_record_id) THEN true
    -- Onboarded and Live: a linked Mingla brand counts too. #4571 final: a
    -- brand that is in public.brands and not deleted.
    WHEN p_to IN ('onboarded', 'live') AND p_brand_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id AND b.deleted_at IS NULL) THEN true
    -- Down inside the band (Live back to Onboarded): the card was already past
    -- the gate. #4571 final: never down into Demo booked here; that needs a
    -- demo that is on, and crm_record_has_demo above already answered no.
    WHEN p_from IN ('meeting', 'onboarded', 'live') AND p_to <> 'meeting'
         AND (public.crm_stage_def('hosts', p_to)->>'pos')::integer < (public.crm_stage_def('hosts', p_from)->>'pos')::integer THEN true
    ELSE false
  END
$function$;

-- ---------------------------------------------------------------------------
-- 2. Tables: the review log and the move runs
-- ---------------------------------------------------------------------------
CREATE TABLE public.crm_review_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id       uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  pipeline        text NOT NULL CHECK (pipeline IN ('hosts','creators')),
  batch           smallint,
  legacy_stage    text NOT NULL,
  from_stage      text NOT NULL,
  from_reason     text,
  to_stage        text NOT NULL,
  proof_rule      text,
  proof           text,
  evidence        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  bulk_id         uuid,
  demo_exempt_at  timestamptz,
  activity_id     uuid,
  actor_email     text NOT NULL,
  at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at       timestamptz,
  undone_by       text,
  undo_reason     text CHECK (undo_reason IS NULL OR char_length(undo_reason) BETWEEN 1 AND 300),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE INDEX crm_review_events_card ON public.crm_review_events (record_id, pipeline, at DESC);
CREATE INDEX crm_review_events_activity ON public.crm_review_events (activity_id);
CREATE INDEX crm_review_events_batch ON public.crm_review_events (batch, at) WHERE undone_at IS NULL;
ALTER TABLE public.crm_review_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_review_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_review_events TO service_role;

CREATE TABLE public.crm_4847_move_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('demo_cards','leads')),
  counts      jsonb NOT NULL,
  actor_email text NOT NULL,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at   timestamptz,
  undone_by   text,
  undo_reason text,
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE TABLE public.crm_4847_move_items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     uuid NOT NULL REFERENCES public.crm_4847_move_runs(id) ON DELETE CASCADE,
  action     text NOT NULL CHECK (action IN ('card_closed','steps_added','lead_linked','card_made')),
  card_id    uuid,          -- the Work card (card_closed)
  booking_id uuid,
  record_id  uuid,          -- the host (or creator) card
  lead_id    uuid,
  before     jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_keys text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX crm_4847_move_items_run ON public.crm_4847_move_items (run_id);
ALTER TABLE public.crm_4847_move_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_4847_move_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_4847_move_runs, public.crm_4847_move_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_4847_move_runs, public.crm_4847_move_items TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Evidence, its counts and the suggestion
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_review_counts(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'email', (SELECT count(*) FROM public.crm_email_log e WHERE e.record_id = p_record),
    'call', (SELECT count(*) FROM public.crm_calls k WHERE k.record_id = p_record),
    'whatsapp', (SELECT count(*) FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id WHERE t.record_id = p_record),
    'note', (SELECT count(*) FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind IN ('note','touch')
               AND a.call_id IS NULL AND COALESCE(a.message_ref, '') NOT LIKE 'wa:%' AND COALESCE(a.via, '') <> 'data_move'),
    'demo', (SELECT count(*) FROM public.crm_record_demos d WHERE d.record_id = p_record),
    'order', (SELECT CASE WHEN EXISTS (
                SELECT 1 FROM public.crm_records c JOIN public.events ev ON ev.brand_id = c.brand_id
                  JOIN public.orders o ON o.event_id = ev.id
                 WHERE c.id = p_record AND o.payment_status IN ('paid','partially_refunded')) THEN 1 ELSE 0 END))
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_counts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_counts(uuid) TO service_role;

CREATE FUNCTION public.crm_4847_review_total(p_counts jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT COALESCE((SELECT sum(v::integer) FROM jsonb_each_text(p_counts) AS t(k, v)), 0)::integer $$;
REVOKE ALL ON FUNCTION public.crm_4847_review_total(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_total(jsonb) TO service_role;

-- The words for a touch's channel ("WhatsApp", "Instagram DM", never a raw id).
CREATE FUNCTION public.crm_4847_channel_words(p_channel text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_channel WHEN 'whatsapp' THEN 'WhatsApp' WHEN 'instagram_dm' THEN 'Instagram DM' WHEN 'tiktok_dm' THEN 'TikTok DM'
                        WHEN 'phone' THEN 'call' WHEN 'in_person' THEN 'meeting in person' WHEN 'email' THEN 'email'
                        ELSE COALESCE(replace(p_channel, '_', ' '), 'touch') END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_channel_words(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_channel_words(text) TO service_role;

-- Everything found for the card, newest first (S41.5). Each item opens in place (its kind and id).
CREATE FUNCTION public.crm_4847_review_evidence(p_record uuid, p_limit integer DEFAULT 40) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH ev AS (
    SELECT 'email'::text AS kind, 'email:' || e.id AS id, COALESCE(e.sent_at, e.created_at) AS at,
           CASE e.direction WHEN 'inbound' THEN 'Email in' ELSE 'Email out' END
             || CASE WHEN e.source = 'gmail_sync' THEN ' (back-fill)' ELSE '' END AS title,
           left(COALESCE(e.subject, '(no subject)') || CASE WHEN e.snippet IS NOT NULL THEN ' · ' || e.snippet ELSE '' END, 240) AS detail
      FROM public.crm_email_log e WHERE e.record_id = p_record
    UNION ALL
    SELECT 'call', 'call:' || k.id, k.started_at,
           CASE k.provider WHEN 'whatsapp' THEN 'WhatsApp call' ELSE 'PressOne call' END
             || CASE WHEN k.answered AND k.duration_seconds IS NOT NULL THEN ' · ' || GREATEST(1, round(k.duration_seconds / 60.0))::integer || ' min'
                     WHEN NOT k.answered THEN ' · no answer' ELSE '' END,
           left(COALESCE('Summary: ' || (k.summary->>'summary'), CASE WHEN k.answered THEN 'Answered; no summary yet' ELSE 'Not answered' END), 240)
      FROM public.crm_calls k WHERE k.record_id = p_record
    UNION ALL
    SELECT 'whatsapp', 'whatsapp:' || m.id, m.occurred_at,
           CASE WHEN m.imported THEN 'WhatsApp export' ELSE 'WhatsApp' END || CASE m.direction WHEN 'inbound' THEN ' · in' ELSE ' · out' END,
           left(COALESCE(m.body, initcap(m.kind)), 240)
      FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id WHERE t.record_id = p_record
    UNION ALL
    SELECT 'note', 'activity:' || a.id, a.occurred_at,
           CASE WHEN a.kind = 'touch' THEN CASE a.direction WHEN 'inbound' THEN 'In: ' ELSE 'Out: ' END || public.crm_4847_channel_words(a.channel)
                     || CASE WHEN a.call_outcome IS NOT NULL THEN ' · ' || replace(a.call_outcome, '_', ' ') ELSE '' END
                ELSE 'Note' END,
           left(COALESCE(a.body, ''), 240)
      FROM public.crm_activity a
     WHERE a.record_id = p_record AND a.kind IN ('note','touch') AND a.call_id IS NULL AND COALESCE(a.message_ref, '') NOT LIKE 'wa:%' AND COALESCE(a.via, '') <> 'data_move'
    UNION ALL
    SELECT 'demo', 'demo:' || d.booking_id, k.call_at,
           'Demo ' || CASE WHEN k.status IN ('cancelled','declined') THEN k.status WHEN k.call_at <= now() THEN 'held' ELSE 'booked' END,
           COALESCE('Outcome: ' || replace(d.outcome, '_', ' '), 'Linked demo on the scheduler')
      FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id WHERE d.record_id = p_record
    UNION ALL
    SELECT 'order', 'orders:' || c.brand_id, max(o.created_at), count(*) || CASE WHEN count(*) = 1 THEN ' paid order' ELSE ' paid orders' END,
           'On ' || COALESCE(max(b.name), 'the linked brand')
      FROM public.crm_records c JOIN public.events evt ON evt.brand_id = c.brand_id JOIN public.orders o ON o.event_id = evt.id
      LEFT JOIN public.brands b ON b.id = c.brand_id
     WHERE c.id = p_record AND o.payment_status IN ('paid','partially_refunded')
     GROUP BY c.brand_id
  )
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', y.kind, 'id', y.id, 'at', y.at, 'title', y.title, 'detail', y.detail)
                                    ORDER BY y.at DESC NULLS LAST, y.id)
                     FROM (SELECT * FROM ev ORDER BY ev.at DESC NULLS LAST, ev.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 200)) y), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_evidence(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_evidence(uuid, integer) TO service_role;

-- The words naming the proof that holds for a stage (S41.6), from the card's own data.
CREATE FUNCTION public.crm_4847_review_proof_text(p_record uuid, p_rule text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_records; v_at timestamptz; v_what text; v_n integer; v_brand text;
BEGIN
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record;
  SELECT b.name INTO v_brand FROM public.brands b WHERE b.id = r.brand_id;
  CASE p_rule
    WHEN 'first_touch' THEN
      SELECT x.at, x.what INTO v_at, v_what FROM (
        SELECT a.occurred_at AS at, CASE WHEN a.call_id IS NOT NULL OR a.channel = 'phone' THEN 'a logged call'
                                         ELSE 'a logged ' || public.crm_4847_channel_words(a.channel) END AS what
          FROM public.crm_activity a WHERE a.record_id = p_record AND a.kind = 'touch' AND a.direction = 'outbound'
        UNION ALL
        SELECT COALESCE(e.sent_at, e.created_at), 'an email sent' FROM public.crm_email_log e WHERE e.record_id = p_record AND e.direction = 'outbound'
      ) x ORDER BY x.at DESC LIMIT 1;
      RETURN COALESCE(v_what, 'a first touch') || CASE WHEN v_at IS NOT NULL THEN ' on ' || to_char(v_at, 'FMDD Mon YYYY') ELSE '' END;
    WHEN 'linked_demo' THEN
      SELECT k.call_at INTO v_at FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
       WHERE d.record_id = p_record AND k.status NOT IN ('cancelled','declined') ORDER BY k.call_at DESC LIMIT 1;
      RETURN 'a linked demo booking' || CASE WHEN v_at IS NOT NULL THEN ' for ' || to_char(v_at, 'FMDD Mon YYYY') ELSE '' END;
    WHEN 'demo_held' THEN
      SELECT k.call_at INTO v_at FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
       WHERE d.record_id = p_record AND k.status NOT IN ('cancelled','declined') AND k.call_at <= now() ORDER BY k.call_at DESC LIMIT 1;
      RETURN 'the demo on ' || COALESCE(to_char(v_at, 'FMDD Mon YYYY'), 'record');
    WHEN 'demo_outcome_yes' THEN
      SELECT d.outcome_at INTO v_at FROM public.crm_record_demos d WHERE d.record_id = p_record AND d.outcome = 'yes' ORDER BY d.outcome_at DESC LIMIT 1;
      RETURN 'demo outcome Yes' || CASE WHEN v_at IS NOT NULL THEN ' on ' || to_char(v_at, 'FMDD Mon YYYY') ELSE '' END;
    WHEN 'brand_on_sale' THEN
      RETURN COALESCE(v_brand, 'the linked brand') || ' is linked and has something on sale';
    WHEN 'first_paid_order' THEN
      SELECT count(*) INTO v_n FROM public.events evt JOIN public.orders o ON o.event_id = evt.id
       WHERE evt.brand_id = r.brand_id AND o.payment_status IN ('paid','partially_refunded');
      RETURN v_n || CASE WHEN v_n = 1 THEN ' paid order on ' ELSE ' paid orders on ' END || COALESCE(v_brand, 'the linked brand');
    WHEN 'agreement_signed' THEN
      RETURN 'the agreement is marked signed';
    ELSE
      RETURN NULL;
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_proof_text(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_proof_text(uuid, text) TO service_role;

-- Every active stage of the pipeline with ok / what is missing, checked as if the card were at New lead
-- (INVARIANT crm-review-proof-from-new-lead), and the suggestion: the furthest stage whose proof holds
-- (the first of a run sharing one proof, so one paid order is First sale, not Selling); no proof: the
-- first stage; an old Lost or Stopped stays (S41.6). Never writes.
CREATE FUNCTION public.crm_4847_review_suggest(p_record uuid, p_pipeline text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r public.crm_records; x public.crm_record_pipelines; s public.crm_stages; v_legacy public.crm_stages;
        v_opts jsonb := '[]'::jsonb; v_ok boolean; v_missing text; v_sug public.crm_stages; v_base public.crm_stages;
        v_rule text; v_proof text; v_old text;
BEGIN
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record;
  SELECT * INTO x FROM public.crm_record_pipelines y WHERE y.record_id = p_record AND y.pipeline = p_pipeline;
  v_old := COALESCE(x.legacy_stage, x.stage);
  SELECT * INTO v_legacy FROM public.crm_stages t WHERE t.pipeline = p_pipeline AND t.id = v_old;
  FOR s IN SELECT t.* FROM public.crm_stages t
            WHERE t.pipeline = p_pipeline AND t.status = 'active' AND t.kind IN ('stage','state')
            ORDER BY t.position, t.id LOOP
    v_missing := NULL;
    IF s.kind = 'stage' THEN
      v_missing := public.crm_stage_proof_missing(p_record, p_pipeline, NULL, s.id);
      -- The demo rule for Demo booked and Live (home Hosts cards): what the stage write itself checks.
      IF v_missing IS NULL AND p_pipeline = 'hosts' AND r.pipeline = 'hosts' AND s.id IN ('meeting','onboarded','live')
         AND s.id IS DISTINCT FROM r.stage AND NOT public.crm_demo_stage_allowed(p_record, s.id) THEN
        v_missing := 'linked_demo';
      END IF;
      IF v_base.id IS NULL THEN v_base := s; END IF;
    END IF;
    v_ok := v_missing IS NULL;
    v_opts := v_opts || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', s.id, 'label', s.label, 'kind', s.kind, 'ok', v_ok, 'proof_rule', s.proof_rule,
      'needs', CASE WHEN NOT v_ok THEN public.crm_4847_proof_words(v_missing) END, 'needs_rule', v_missing)));
  END LOOP;

  IF v_legacy.kind = 'state' THEN
    v_sug := v_legacy; v_rule := 'reason';
    v_proof := format('it was %s before; %s stays %s', v_legacy.label, v_legacy.label, v_legacy.label);
  ELSE
    -- The furthest stage with a real proof that holds.
    SELECT t.* INTO v_sug FROM public.crm_stages t
     WHERE t.pipeline = p_pipeline AND t.status = 'active' AND t.kind = 'stage' AND t.proof_rule NOT IN ('none','reason')
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_opts) o WHERE o->>'id' = t.id AND (o->>'ok')::boolean)
     ORDER BY t.position DESC, t.id LIMIT 1;
    IF v_sug.id IS NOT NULL THEN
      -- The first of a run of stages sharing that proof (First sale before Selling).
      SELECT t.* INTO v_sug FROM public.crm_stages t
       WHERE t.pipeline = p_pipeline AND t.status = 'active' AND t.kind = 'stage' AND t.proof_rule = v_sug.proof_rule
         AND t.position <= v_sug.position
         AND NOT EXISTS (SELECT 1 FROM public.crm_stages u WHERE u.pipeline = p_pipeline AND u.status = 'active' AND u.kind = 'stage'
                           AND u.position > t.position AND u.position < v_sug.position AND u.proof_rule <> v_sug.proof_rule)
       ORDER BY t.position, t.id LIMIT 1;
      v_rule := v_sug.proof_rule;
      v_proof := public.crm_4847_review_proof_text(p_record, v_rule);
    ELSE
      v_sug := v_base; v_rule := NULL; v_proof := NULL;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'stage', v_sug.id, 'label', v_sug.label, 'proof_rule', v_rule, 'proof', v_proof,
    'old_stage', v_old, 'old_label', COALESCE(v_legacy.label, v_old), 'options', v_opts);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_suggest(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_suggest(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Reads: the queue and one card (agents may read: they may suggest)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_review_batch_label(p_batch smallint) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_batch WHEN 1 THEN 'Live, Onboarded, Demo booked' WHEN 2 THEN 'Replied, Contacted'
                      WHEN 3 THEN 'Prospects, a page at a time' WHEN 4 THEN 'Lost, with evidence only'
                      WHEN 5 THEN 'Creators' ELSE 'Other' END
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_batch_label(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_batch_label(smallint) TO service_role;

-- Batches in the decided order with done of total (live counts, S41.2), and one page of rows.
-- show: open (default) | done | all. evidence: any (default) | with | none.
CREATE FUNCTION public.crm_review_queue(p_batch smallint DEFAULT 1, p_show text DEFAULT 'open', p_evidence text DEFAULT 'any',
                                        p_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_show text := COALESCE(p_show, 'open'); v_ev text := COALESCE(p_evidence, 'any');
        v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100); v_off integer := GREATEST(COALESCE(p_offset, 0), 0);
        v_batches jsonb; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v_show NOT IN ('open','done','all') THEN
    RAISE EXCEPTION 'invalid_show: Show open, done or all.' USING ERRCODE = '22023';
  END IF;
  IF v_ev NOT IN ('any','with','none') THEN
    RAISE EXCEPTION 'invalid_evidence: Show any, with evidence or with none.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('batch', b.batch, 'label', public.crm_4847_review_batch_label(b.batch),
                                               'total', b.total, 'done', b.done) ORDER BY b.batch), '[]'::jsonb)
    INTO v_batches
    FROM (SELECT x.review_batch AS batch, count(*) AS total, count(*) FILTER (WHERE x.review_state = 'reviewed') AS done
            FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
           WHERE x.review_state IS NOT NULL AND x.review_batch IS NOT NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL
           GROUP BY x.review_batch) b;

  WITH base AS (
    SELECT x.*, c.name, c.region_id, public.crm_4847_review_counts(x.record_id) AS counts,
           (SELECT s.position FROM public.crm_stages s WHERE s.pipeline = x.pipeline AND s.id = x.legacy_stage) AS old_pos
      FROM public.crm_record_pipelines x JOIN public.crm_records c ON c.id = x.record_id
     WHERE x.review_batch = p_batch AND x.review_state IS NOT NULL AND c.deleted_at IS NULL AND c.archived_at IS NULL
       AND (v_show = 'all' OR (v_show = 'open' AND x.review_state = 'needs_review') OR (v_show = 'done' AND x.review_state = 'reviewed'))
  ), f AS (
    SELECT base.*, public.crm_4847_review_total(base.counts) AS n_ev FROM base
  ), g AS (
    SELECT * FROM f WHERE v_ev = 'any' OR (v_ev = 'with' AND f.n_ev > 0) OR (v_ev = 'none' AND f.n_ev = 0)
  )
  SELECT (SELECT count(*) FROM g),
         COALESCE((SELECT jsonb_agg(row ORDER BY ord) FROM (
           SELECT jsonb_build_object(
                    'record_id', g.record_id, 'pipeline', g.pipeline, 'name', g.name, 'review_state', g.review_state,
                    'old_stage', g.legacy_stage, 'old_label', public.crm_stage_def(g.pipeline, g.legacy_stage)->>'label',
                    'stage', g.stage, 'stage_label', public.crm_stage_def(g.pipeline, g.stage)->>'label',
                    'counts', g.counts, 'evidence_total', g.n_ev, 'reviewed_at', g.reviewed_at,
                    'reviewed_by', CASE WHEN g.reviewed_by IS NOT NULL THEN public.ops_name(g.reviewed_by) END,
                    'suggested', (SELECT jsonb_build_object('stage', s->>'stage', 'label', s->>'label', 'proof', s->>'proof', 'proof_rule', s->>'proof_rule')
                                    FROM public.crm_4847_review_suggest(g.record_id, g.pipeline) s)) AS row,
                  row_number() OVER (ORDER BY
                    -- Batch 1: Live, Onboarded, then Demo booked; batch 2: Replied first (they come first on the call list).
                    g.old_pos DESC NULLS LAST, (g.n_ev > 0) DESC, g.name, g.record_id) AS ord
             FROM g ORDER BY ord OFFSET v_off LIMIT v_lim) p), '[]'::jsonb)
    INTO v_total, v_rows;

  RETURN jsonb_build_object('batches', v_batches, 'batch', p_batch, 'label', public.crm_4847_review_batch_label(p_batch),
                            'show', v_show, 'evidence', v_ev, 'total', v_total, 'offset', v_off, 'limit', v_lim, 'rows', v_rows,
                            'can_confirm', v.via IS NULL, 'is_admin', public.is_admin_user());
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_queue(smallint, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_queue(smallint, text, text, integer, integer) TO authenticated, service_role;

CREATE FUNCTION public.crm_review_card(p_record uuid, p_pipeline text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; c public.crm_records; x public.crm_record_pipelines; v_pipe text; e public.crm_review_events;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  SELECT * INTO x FROM public.crm_record_pipelines y WHERE y.record_id = p_record AND y.pipeline = v_pipe;
  IF NOT FOUND OR x.review_state IS NULL THEN
    RAISE EXCEPTION 'not_in_review: This card was made after the move, so it has nothing to review.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.crm_review_events z WHERE z.record_id = p_record AND z.pipeline = v_pipe AND z.undone_at IS NULL
   ORDER BY z.at DESC, z.id DESC LIMIT 1;
  RETURN jsonb_build_object(
    'record_id', p_record, 'pipeline', v_pipe, 'name', c.name, 'review_state', x.review_state, 'batch', x.review_batch,
    'old_stage', x.legacy_stage, 'old_label', public.crm_stage_def(v_pipe, x.legacy_stage)->>'label',
    'stage', x.stage, 'stage_label', public.crm_stage_def(v_pipe, x.stage)->>'label',
    'reviewed_at', x.reviewed_at, 'reviewed_by', CASE WHEN x.reviewed_by IS NOT NULL THEN public.ops_name(x.reviewed_by) END,
    'counts', public.crm_4847_review_counts(p_record),
    'evidence', public.crm_4847_review_evidence(p_record, 40),
    'suggested', public.crm_4847_review_suggest(p_record, v_pipe),
    'last_review', CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('id', e.id, 'to_stage', e.to_stage, 'proof', e.proof, 'reason', e.reason,
                                                                        'at', e.at, 'by', public.ops_name(e.actor_email)) END,
    'can_confirm', v.via IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_card(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_card(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Confirm (a person), in one place for the single and the bulk form
-- ---------------------------------------------------------------------------
-- Refuses an agent (INVARIANT crm-review-person-only).
CREATE FUNCTION public.crm_4847_review_person() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'needs_a_person: Only a person can confirm or undo a review. An agent may suggest a stage; ask your person to confirm it in Work › Review.'
      USING ERRCODE = '42501';
  END IF;
  RETURN v.actor_email;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_person() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_person() TO service_role;

CREATE FUNCTION public.crm_4847_review_apply(p_actor text, p_record uuid, p_pipeline text, p_stage text, p_evidence jsonb,
                                             p_reason text, p_bulk uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; x public.crm_record_pipelines; t public.crm_stages; v_pipe text; v_missing text; v_sug jsonb;
        v_rule text; v_proof text; v_ev jsonb := '[]'::jsonb; v_known jsonb; v_item jsonb; v_act uuid; v_now timestamptz := clock_timestamp();
        v_event bigint; v_body text; v_from text; v_from_reason text;
BEGIN
  c := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  PERFORM public.ops_claim_assert('crm_record', c.id, p_actor, NULL);
  SELECT * INTO x FROM public.crm_record_pipelines y WHERE y.record_id = p_record AND y.pipeline = v_pipe FOR UPDATE;
  IF x.review_state IS DISTINCT FROM 'needs_review' THEN
    RAISE EXCEPTION '%', CASE WHEN x.review_state = 'reviewed'
        THEN 'already_reviewed: This card has been reviewed already. Undo that review first to change it here.'
        ELSE 'not_in_review: This card was made after the move, so it has nothing to review.' END
      USING ERRCODE = '22023';
  END IF;
  SELECT * INTO t FROM public.crm_stages s WHERE s.pipeline = v_pipe AND s.id = p_stage;
  IF NOT FOUND OR t.status <> 'active' OR t.kind NOT IN ('stage','state') THEN
    RAISE EXCEPTION '%', format('invalid_stage: %s is not a stage a card can be reviewed into in %s.', COALESCE(p_stage, 'nothing'), v_pipe)
      USING ERRCODE = '22023';
  END IF;
  -- Proof, checked as if from New lead (never from the old stage), and the demo rule.
  v_sug := public.crm_4847_review_suggest(p_record, v_pipe);
  SELECT o->>'needs' INTO v_missing FROM jsonb_array_elements(v_sug->'options') o WHERE o->>'id' = p_stage AND NOT (o->>'ok')::boolean;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '%', format('proof_required: %s needs %s. Pick a stage whose proof exists.', t.label, v_missing)
      USING ERRCODE = '22023', DETAIL = t.proof_rule;
  END IF;
  v_rule := CASE WHEN t.kind = 'state' THEN 'reason' WHEN t.proof_rule IN ('none','reason') THEN NULL ELSE t.proof_rule END;
  v_proof := CASE WHEN v_sug->>'stage' = p_stage AND v_sug->>'proof' IS NOT NULL THEN v_sug->>'proof'
                  WHEN v_rule IS NOT NULL AND v_rule <> 'reason' THEN public.crm_4847_review_proof_text(p_record, v_rule) END;
  -- The evidence named must be the card's own.
  IF p_evidence IS NOT NULL AND jsonb_typeof(p_evidence) = 'array' AND jsonb_array_length(p_evidence) > 0 THEN
    IF jsonb_array_length(p_evidence) > 50 THEN
      RAISE EXCEPTION 'too_much_evidence: Name up to 50 items.' USING ERRCODE = '22023';
    END IF;
    v_known := public.crm_4847_review_evidence(p_record, 200);
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_evidence) LOOP
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_known) k WHERE k->>'id' = v_item #>> '{}') THEN
        RAISE EXCEPTION '%', format('unknown_evidence: %s is not evidence on this card.', v_item #>> '{}') USING ERRCODE = '22023';
      END IF;
      v_ev := v_ev || jsonb_build_array(v_item #>> '{}');
    END LOOP;
  END IF;

  IF v_pipe = c.pipeline THEN v_from := c.stage; v_from_reason := c.stage_reason;
  ELSE v_from := x.stage; v_from_reason := x.stage_reason; END IF;
  v_body := left(format('Reviewed: %s → %s.%s %s',
                        COALESCE(public.crm_stage_def(v_pipe, x.legacy_stage)->>'label', x.legacy_stage), t.label,
                        CASE WHEN v_proof IS NOT NULL THEN ' Proof: ' || v_proof || '.' ELSE '' END, p_reason), 4000);
  IF v_from IS DISTINCT FROM p_stage THEN
    IF v_pipe = c.pipeline THEN
      UPDATE public.crm_records SET stage = p_stage, stage_reason = CASE WHEN t.kind = 'state' THEN p_reason END,
             updated_by = p_actor, updated_at = v_now
       WHERE id = c.id;
    ELSE
      UPDATE public.crm_record_pipelines SET stage = p_stage, stage_reason = CASE WHEN t.kind = 'state' THEN p_reason END
       WHERE record_id = c.id AND pipeline = v_pipe;
      UPDATE public.crm_records SET updated_by = p_actor, updated_at = v_now WHERE id = c.id;
    END IF;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
    VALUES (c.id, 'stage_move', p_actor, NULL, v_body, v_from, p_stage, v_now, v_now, v_pipe)
    RETURNING id INTO v_act;
  ELSE
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (c.id, 'note', p_actor, 'data_move', v_body, v_now, v_now, v_pipe)
    RETURNING id INTO v_act;
  END IF;
  UPDATE public.crm_record_pipelines SET review_state = 'reviewed', reviewed_at = v_now, reviewed_by = p_actor
   WHERE record_id = c.id AND pipeline = v_pipe;
  INSERT INTO public.crm_review_events (record_id, pipeline, batch, legacy_stage, from_stage, from_reason, to_stage, proof_rule, proof,
                                        evidence, reason, bulk_id, demo_exempt_at, activity_id, actor_email, at)
  VALUES (c.id, v_pipe, x.review_batch, x.legacy_stage, v_from, v_from_reason, p_stage, v_rule, v_proof,
          v_ev, p_reason, p_bulk, CASE WHEN v_pipe = c.pipeline THEN c.demo_rule_exempt_at END, v_act, p_actor, v_now)
  RETURNING id INTO v_event;
  -- The audit row names the activity, and says automations were skipped: a review starts nothing.
  PERFORM public.crm_4847_audit(p_actor, 'crm.review_confirm', 'crm_record', c.id::text,
    jsonb_strip_nulls(jsonb_build_object('pipeline', v_pipe, 'activity_id', v_act, 'automations', 'skipped', 'review_event', v_event,
                                         'before', v_from, 'after', p_stage, 'legacy_stage', x.legacy_stage, 'proof_rule', v_rule,
                                         'evidence', v_ev, 'bulk_id', p_bulk)), p_reason);
  RETURN jsonb_build_object('record_id', c.id, 'pipeline', v_pipe, 'from', v_from, 'to', p_stage, 'label', t.label,
                            'old_label', public.crm_stage_def(v_pipe, x.legacy_stage)->>'label', 'proof', v_proof,
                            'review_event', v_event, 'activity_id', v_act);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_apply(text, uuid, text, text, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_apply(text, uuid, text, text, jsonb, text, uuid) TO service_role;

CREATE FUNCTION public.crm_review_confirm(p_record uuid, p_pipeline text, p_stage text, p_evidence jsonb DEFAULT '[]'::jsonb,
                                          p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text;
BEGIN
  v_actor := public.crm_4847_review_person();
  v_reason := public.crm_4847_reason(p_reason);
  RETURN public.crm_4847_review_apply(v_actor, p_record, p_pipeline, p_stage, p_evidence, v_reason, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_confirm(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_confirm(uuid, text, text, jsonb, text) TO authenticated, service_role;

-- S41.10: a page (up to 25) of cards with no evidence, all to the stage each one is suggested
-- (New lead; Lost stays Lost), with one reason. All or nothing.
CREATE FUNCTION public.crm_review_confirm_bulk(p_records uuid[], p_pipeline text, p_stage text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text; v_bulk uuid := gen_random_uuid(); v_id uuid; v_n integer := 0; v_sug jsonb; v_name text;
BEGIN
  v_actor := public.crm_4847_review_person();
  v_reason := public.crm_4847_reason(p_reason);
  IF p_records IS NULL OR cardinality(p_records) = 0 THEN
    RAISE EXCEPTION 'nothing_picked: Tick the cards to confirm.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_records) > 25 THEN
    RAISE EXCEPTION 'too_many: Confirm a page of 25 at most.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_records) <> (SELECT count(DISTINCT u) FROM unnest(p_records) u) THEN
    RAISE EXCEPTION 'duplicate_card: A card is ticked twice.' USING ERRCODE = '22023';
  END IF;
  FOREACH v_id IN ARRAY p_records LOOP
    SELECT c.name INTO v_name FROM public.crm_records c WHERE c.id = v_id;
    IF public.crm_4847_review_total(public.crm_4847_review_counts(v_id)) > 0 THEN
      RAISE EXCEPTION '%', format('has_evidence: %s has evidence. Review it on its own.', COALESCE(v_name, 'A card')) USING ERRCODE = '22023';
    END IF;
    v_sug := public.crm_4847_review_suggest(v_id, p_pipeline);
    IF v_sug->>'stage' IS DISTINCT FROM p_stage THEN
      RAISE EXCEPTION '%', format('not_suggested: %s is suggested %s, not this stage. Review it on its own.', COALESCE(v_name, 'A card'),
                                  COALESCE(v_sug->>'label', 'another stage'))
        USING ERRCODE = '22023';
    END IF;
    PERFORM public.crm_4847_review_apply(v_actor, v_id, p_pipeline, p_stage, '[]'::jsonb, v_reason, v_bulk);
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('confirmed', v_n, 'stage', p_stage, 'bulk_id', v_bulk);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_confirm_bulk(uuid[], text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_confirm_bulk(uuid[], text, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Undo: one card (any person), or a batch since a time (admins, typed count)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_review_undo_core(p_actor text, p_record uuid, p_pipeline text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.crm_records; x public.crm_record_pipelines; e public.crm_review_events; v_pipe text; v_now timestamptz := clock_timestamp();
        v_act uuid; v_cur text;
BEGIN
  c := public.crm_4847_record_in(p_record, p_pipeline);
  v_pipe := COALESCE(p_pipeline, c.pipeline);
  SELECT * INTO x FROM public.crm_record_pipelines y WHERE y.record_id = p_record AND y.pipeline = v_pipe FOR UPDATE;
  IF x.review_state IS DISTINCT FROM 'reviewed' THEN
    RAISE EXCEPTION 'not_reviewed: This card has no review to undo.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.crm_review_events z WHERE z.record_id = p_record AND z.pipeline = v_pipe AND z.undone_at IS NULL
   ORDER BY z.at DESC, z.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_reviewed: This card has no review to undo.' USING ERRCODE = '22023';
  END IF;
  v_cur := CASE WHEN v_pipe = c.pipeline THEN c.stage ELSE x.stage END;
  IF v_cur IS DISTINCT FROM e.to_stage THEN
    RAISE EXCEPTION '%', format('moved_since: This card moved to %s after its review, so the review cannot be put back. Move it by hand.',
                                public.crm_stage_def(v_pipe, v_cur)->>'label')
      USING ERRCODE = '22023';
  END IF;
  PERFORM public.crm_4847_review_restore(true);
  IF v_cur IS DISTINCT FROM e.from_stage THEN
    IF v_pipe = c.pipeline THEN
      -- The grandfathered demo exemption first, so the demo rule lets the card back where it was.
      IF e.demo_exempt_at IS NOT NULL THEN
        UPDATE public.crm_records SET demo_rule_exempt_at = e.demo_exempt_at WHERE id = c.id;
      END IF;
      UPDATE public.crm_records SET stage = e.from_stage, stage_reason = e.from_reason, updated_by = p_actor, updated_at = v_now
       WHERE id = c.id;
    ELSE
      UPDATE public.crm_record_pipelines SET stage = e.from_stage, stage_reason = e.from_reason WHERE record_id = c.id AND pipeline = v_pipe;
    END IF;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at, pipeline)
    VALUES (c.id, 'stage_move', p_actor, NULL, left('Review undone: back to the old stage, Needs review again. ' || p_reason, 4000),
            v_cur, e.from_stage, v_now, v_now, v_pipe)
    RETURNING id INTO v_act;
  ELSE
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (c.id, 'note', p_actor, 'data_move', left('Review undone: Needs review again. ' || p_reason, 4000), v_now, v_now, v_pipe)
    RETURNING id INTO v_act;
  END IF;
  PERFORM public.crm_4847_review_restore(false);
  UPDATE public.crm_record_pipelines SET review_state = 'needs_review', reviewed_at = NULL, reviewed_by = NULL
   WHERE record_id = c.id AND pipeline = v_pipe;
  UPDATE public.crm_review_events SET undone_at = v_now, undone_by = p_actor, undo_reason = p_reason WHERE id = e.id;
  PERFORM public.crm_4847_audit(p_actor, 'crm.review_undo', 'crm_record', c.id::text,
    jsonb_build_object('pipeline', v_pipe, 'activity_id', v_act, 'automations', 'skipped', 'review_event', e.id,
                       'before', v_cur, 'after', e.from_stage), p_reason);
  RETURN jsonb_build_object('record_id', c.id, 'pipeline', v_pipe, 'stage', e.from_stage,
                            'label', public.crm_stage_def(v_pipe, e.from_stage)->>'label', 'review_event', e.id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_review_undo_core(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_review_undo_core(text, uuid, text, text) TO service_role;

CREATE FUNCTION public.crm_review_undo(p_record uuid, p_pipeline text DEFAULT NULL, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text;
BEGIN
  v_actor := public.crm_4847_review_person();
  v_reason := public.crm_4847_reason(p_reason);
  RETURN public.crm_4847_review_undo_core(v_actor, p_record, p_pipeline, v_reason);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_undo(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_undo(uuid, text, text) TO authenticated, service_role;

-- With p_expected NULL: a preview (how many would go back). Otherwise the typed count must match.
CREATE FUNCTION public.crm_review_undo_batch(p_batch smallint, p_since timestamptz, p_expected integer DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text; v_n integer; r record; v_done integer := 0;
BEGIN
  v_actor := public.crm_4847_review_person();
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only admins can undo a whole batch.' USING ERRCODE = '42501';
  END IF;
  IF p_since IS NULL THEN
    RAISE EXCEPTION 'since_required: Say from when to undo.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_n FROM public.crm_review_events e
    JOIN public.crm_record_pipelines x ON x.record_id = e.record_id AND x.pipeline = e.pipeline AND x.review_state = 'reviewed'
   WHERE e.batch = p_batch AND e.at >= p_since AND e.undone_at IS NULL
     AND e.id = (SELECT max(z.id) FROM public.crm_review_events z WHERE z.record_id = e.record_id AND z.pipeline = e.pipeline AND z.undone_at IS NULL);
  IF p_expected IS NULL THEN
    RETURN jsonb_build_object('preview', true, 'count', v_n, 'batch', p_batch, 'since', p_since);
  END IF;
  v_reason := public.crm_4847_reason(p_reason);
  IF p_expected <> v_n THEN
    RAISE EXCEPTION '%', format('count_mismatch: %s cards would be put back, not %s. Type the number shown.', v_n, p_expected) USING ERRCODE = '22023';
  END IF;
  FOR r IN SELECT e.record_id, e.pipeline FROM public.crm_review_events e
            JOIN public.crm_record_pipelines x ON x.record_id = e.record_id AND x.pipeline = e.pipeline AND x.review_state = 'reviewed'
           WHERE e.batch = p_batch AND e.at >= p_since AND e.undone_at IS NULL
             AND e.id = (SELECT max(z.id) FROM public.crm_review_events z WHERE z.record_id = e.record_id AND z.pipeline = e.pipeline AND z.undone_at IS NULL)
           ORDER BY e.id LOOP
    PERFORM public.crm_4847_review_undo_core(v_actor, r.record_id, r.pipeline, v_reason);
    v_done := v_done + 1;
  END LOOP;
  RETURN jsonb_build_object('preview', false, 'undone', v_done, 'batch', p_batch);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_review_undo_batch(smallint, timestamptz, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_review_undo_batch(smallint, timestamptz, integer, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The card's pipelines say when its review batch is still open (S41.12: the old stage shows
--    struck through beside the new one until the batch closes).
-- ---------------------------------------------------------------------------
-- Copied from 20290114044847_issue_4847_m3_record_pipelines.sql; #4847 M18: old label, reviewed and
-- whether the batch is still open.
CREATE OR REPLACE FUNCTION public.crm_record_pipelines_json(p_record uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'pipeline', x.pipeline, 'is_home', x.is_home, 'stage', x.stage,
      'stage_label', public.crm_stage_def(x.pipeline, x.stage)->>'label',
      'grade', x.grade, 'grade_source', x.grade_source,
      'parked_until', x.parked_until, 'parked_reason', x.parked_reason, 'park_rounds', x.park_rounds,
      'call_tries', x.call_tries, 'sequences_paused_until', x.sequences_paused_until,
      'review_state', x.review_state, 'legacy_stage', x.legacy_stage,
      'legacy_label', public.crm_stage_def(x.pipeline, x.legacy_stage)->>'label',                       -- #4847 M18
      'reviewed_at', x.reviewed_at,                                                                       -- #4847 M18
      'review_batch_open', x.review_batch IS NOT NULL AND EXISTS (                                        -- #4847 M18
         SELECT 1 FROM public.crm_record_pipelines y WHERE y.review_batch = x.review_batch AND y.review_state = 'needs_review'),
      'main_icp', (SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = x.record_id AND i.pipeline = x.pipeline AND i.is_main),
      'main_owner', (SELECT o.owner_email FROM public.crm_record_owners o WHERE o.record_id = x.record_id
                       AND COALESCE(o.pipeline, CASE WHEN x.is_home THEN x.pipeline END) = x.pipeline AND o.is_main))
    ORDER BY x.is_home DESC, x.pipeline), '[]'::jsonb)
  FROM public.crm_record_pipelines x WHERE x.record_id = p_record
$$;


-- ---------------------------------------------------------------------------
-- 7b. History: a review's row says it can be undone (S41.9). Copied from
--     20290114164847_issue_4847_m16_upload_history_runs.sql; #4847 M18 edit marked.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_history(p_record uuid, p_filter text DEFAULT 'all'::text, p_pipeline text DEFAULT NULL::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; c public.crm_records; v_filter text := COALESCE(p_filter, 'all'); v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
        v_before timestamptz := COALESCE(p_before, 'infinity'::timestamptz); v_rows jsonb; v_more boolean; v_hear boolean;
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
  v_hear := public.crm_4847_can_hear(p_record);

  WITH h AS (
    -- Activity: calls, messages, notes, stage moves, the created row. A call row carries its call (S29.7).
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
                                               WHEN a.call_id IS NOT NULL THEN initcap(a.direction) || ' call'
                                               ELSE initcap(a.direction) || ' ' || replace(a.channel, '_', ' ') END
                        ELSE 'Note' END,
              'detail', a.body, 'channel', a.channel, 'direction', a.direction, 'call_outcome', a.call_outcome,
              'duration_seconds', a.duration_seconds,
              'who', CASE WHEN a.actor_email IS NULL OR a.via = 'system' THEN 'Mingla' ELSE public.ops_name(a.actor_email) END,
              'via', a.via,
              -- #4847 M18: a review's row carries its id while it can still be undone (S41.9, later from History).
              'review_id', (SELECT z.id FROM public.crm_review_events z WHERE z.activity_id = a.id AND z.undone_at IS NULL
                               AND z.id = (SELECT max(y.id) FROM public.crm_review_events y WHERE y.record_id = z.record_id AND y.pipeline = z.pipeline)),
              'call', (SELECT public.crm_4847_call_row(k) || jsonb_build_object('can_hear', v_hear)
                         FROM public.crm_calls k WHERE k.id = a.call_id))) AS row
       FROM public.crm_activity a WHERE a.record_id = p_record AND a.occurred_at < v_before
      ORDER BY a.occurred_at DESC LIMIT v_lim + 1)
    UNION ALL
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
    -- Emails in and out (S28.6), with where they came from and opens.
    (SELECT COALESCE(e.sent_at, e.created_at), 'email:' || e.id, 'email', 'emails', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', initcap(e.direction) || ' email: ' || COALESCE(e.subject, '(no subject)'),
              'detail', e.snippet, 'direction', e.direction, 'mailbox', e.mailbox, 'source', e.source, 'thread', e.thread_id,
              'opened_at', e.opened_at,
              'who', CASE WHEN e.direction = 'inbound' THEN e.from_address
                          ELSE public.ops_name(COALESCE(e.sent_by_email, CASE WHEN e.source = 'connector' THEN e.logged_by END, e.mailbox)) END))
       FROM public.crm_email_log e WHERE e.record_id = p_record AND COALESCE(e.sent_at, e.created_at) < v_before
      ORDER BY COALESCE(e.sent_at, e.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT COALESCE(s.sent_at, s.due_at, s.created_at), 'send:' || s.id, 'automation_send', 'automations', COALESCE(ru.pipeline, 'both'),
            jsonb_strip_nulls(jsonb_build_object('what', format('Automation email %s: %s', s.status, COALESCE(f.name, au.name)),
              'detail', COALESCE(s.held_reason, s.skip_reason), 'status', s.status, 'opened_at', s.opened_at, 'clicked_at', s.clicked_at,
              'who', 'Mingla', 'send_id', s.id, 'automation_id', ru.automation_id, 'has_copy', s.rendered_html IS NOT NULL))
       FROM public.form_automation_sends s
       JOIN public.form_automation_runs ru ON ru.id = s.run_id
       JOIN public.automations au ON au.id = ru.automation_id
       LEFT JOIN public.form_submissions fs ON fs.id = ru.submission_id
       LEFT JOIN public.forms f ON f.id = ru.form_id
      WHERE (fs.crm_record_id = p_record OR ru.record_id = p_record) AND ru.test_recipient IS NULL
        AND COALESCE(s.sent_at, s.due_at, s.created_at) < v_before
      ORDER BY COALESCE(s.sent_at, s.due_at, s.created_at) DESC LIMIT v_lim + 1)
    UNION ALL
    (SELECT al.created_at, 'alert:' || al.id, 'alert', 'automations', al.pipeline,
            jsonb_strip_nulls(jsonb_build_object('what', al.title, 'who', 'Mingla',
              'told', (SELECT jsonb_agg(public.ops_name(t)) FROM jsonb_array_elements_text(al.meta->'told') t),
              'cleared_at', al.cleared_at, 'cleared_by', CASE WHEN al.cleared_by = 'system' THEN 'Mingla' ELSE public.ops_name(al.cleared_by) END,
              'detail', al.clear_reason))
       FROM public.crm_alerts al WHERE al.record_id = p_record AND al.created_at < v_before
      ORDER BY al.created_at DESC LIMIT v_lim + 1)
    UNION ALL
    -- Old WhatsApp chats from the phone exports (S30.6): original times, who wrote each line.
    (SELECT m.occurred_at, 'wa_import:' || m.id, 'whatsapp_import', 'calls_messages', 'both',
            jsonb_strip_nulls(jsonb_build_object('what', 'WhatsApp (imported): ' || COALESCE(m.import_author, ''), 'detail', m.body,
              'channel', 'whatsapp', 'direction', m.direction, 'who', m.import_author, 'imported', true))
       FROM public.whatsapp_messages m JOIN public.whatsapp_threads t ON t.id = m.thread_id
      WHERE t.record_id = p_record AND m.imported AND m.occurred_at < v_before
      ORDER BY m.occurred_at DESC LIMIT v_lim + 1)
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
$function$;
-- ---------------------------------------------------------------------------
-- 8. The demo Work cards (Spec §6 step 7) and the demo steps of older bookings
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_move_admin() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text;
BEGIN
  v_actor := public.crm_4847_review_person();
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: Only admins can run the data moves.' USING ERRCODE = '42501';
  END IF;
  RETURN v_actor;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_move_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_move_admin() TO service_role;

-- A dry run counts and changes nothing. The real run, for each open Work card made by a booking:
--   the booking is linked to a host card  -> the card gets its demo steps (future calls) and a History
--                                            line, and the Work card closes as "moved to the card"
--                                            (ops_work_events closed, via system; history kept);
--   no host card yet                      -> left open (link the booking first, then run again);
--   a review was asked, or a person is tagged on it -> left open (a person is on it).
-- Then every linked booking with a call still ahead and no demo steps gets them (older bookings).
CREATE FUNCTION public.crm_4847_move_demo_cards(p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_run uuid; r record; c public.ops_work_cards; v_col uuid; v_before jsonb; v_keys text[];
        v_open integer := 0; v_move integer := 0; v_no_card integer := 0; v_busy integer := 0; v_steps integer := 0; v_older integer := 0;
        v_now timestamptz := clock_timestamp(); v_rec_name text;
BEGIN
  v_actor := public.crm_4847_move_admin();
  IF NOT COALESCE(p_dry_run, true) THEN
    INSERT INTO public.crm_4847_move_runs (kind, counts, actor_email) VALUES ('demo_cards', '{}'::jsonb, v_actor) RETURNING id INTO v_run;
    SELECT s.id INTO v_col FROM public.ops_work_statuses s WHERE s.grp = 'done' AND s.archived_at IS NULL ORDER BY s.position LIMIT 1;
  END IF;
  FOR r IN
    SELECT a.id AS action_id, a.card_id, a.booking_id, a.automation_kind, k.call_at, k.status AS booking_status,
           (SELECT d.record_id FROM public.crm_record_demos d JOIN public.crm_records h ON h.id = d.record_id
             WHERE d.booking_id = a.booking_id AND h.deleted_at IS NULL AND h.archived_at IS NULL LIMIT 1) AS record_id
      FROM public.booking_work_actions a
      JOIN public.ops_work_cards w ON w.id = a.card_id
      JOIN public.book_call_leads k ON k.id = a.booking_id
     WHERE w.status <> 'done' AND w.archived_at IS NULL
     ORDER BY k.call_at, a.automation_kind
  LOOP
    v_open := v_open + 1;
    SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = r.card_id FOR UPDATE;
    IF r.record_id IS NULL THEN v_no_card := v_no_card + 1; CONTINUE; END IF;
    IF c.review_requested_at IS NOT NULL OR c.person_reason IS NOT NULL THEN v_busy := v_busy + 1; CONTINUE; END IF;
    v_move := v_move + 1;
    IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
    -- The demo steps on the host card (only while the call is still ahead).
    v_keys := ARRAY[]::text[];
    IF r.call_at > now() AND r.booking_status IN ('booked','moved') THEN
      SELECT COALESCE(array_agg(al.dedupe_key), ARRAY[]::text[]) INTO v_keys FROM public.crm_alerts al
       WHERE al.dedupe_key IN ('demo_confirm:' || r.booking_id, 'demo_reconfirm:' || r.booking_id);
      IF public.crm_4847_demo_steps_sync(r.booking_id) > 0 THEN v_steps := v_steps + 1; END IF;
      -- Only the keys this run added are cleared by its undo.
      SELECT COALESCE(array_agg(al.dedupe_key), ARRAY[]::text[]) INTO v_keys FROM public.crm_alerts al
       WHERE al.dedupe_key IN ('demo_confirm:' || r.booking_id, 'demo_reconfirm:' || r.booking_id) AND NOT (al.dedupe_key = ANY (v_keys));
    END IF;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
    VALUES (r.record_id, 'note', v_actor, 'data_move',
            left(format('Demo Work card #%s moved to this card: %s. Its steps live here now; the Work card is closed with its history kept.',
                        c.number, c.title), 4000), v_now, v_now, 'hosts');
    v_before := jsonb_build_object('status', c.status, 'status_id', c.status_id, 'revision', c.revision, 'working_by', c.working_by,
                                   'working_via', c.working_via);
    UPDATE public.ops_work_cards w SET status = 'done', status_id = COALESCE(v_col, w.status_id), close_kind = 'system',
           close_reason = 'Moved to the host card: its demo steps live there now (#4847).', result = 'Moved to the card.',
           closed_at = v_now, closed_by = v_actor, closed_via = 'system', working_by = NULL, working_via = NULL,
           revision = w.revision + 1, updated_by = v_actor, updated_via = 'system', updated_at = v_now
     WHERE w.id = c.id;
    PERFORM public.ops_card_event(c.id, v_actor, 'system', 'closed', 'Moved to the host card: its demo steps live there now.',
                                  public.ops_card_snapshot(c.id), public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
    INSERT INTO public.crm_4847_move_items (run_id, action, card_id, booking_id, record_id, before, alert_keys)
    VALUES (v_run, 'card_closed', c.id, r.booking_id, r.record_id, v_before, v_keys);
  END LOOP;

  -- Older bookings: linked, call still ahead, booked or moved, with no demo steps yet.
  FOR r IN
    SELECT k.id AS booking_id, d.record_id FROM public.book_call_leads k
      JOIN public.crm_record_demos d ON d.booking_id = k.id JOIN public.crm_records h ON h.id = d.record_id
     WHERE k.call_at > now() AND k.status IN ('booked','moved') AND h.deleted_at IS NULL AND h.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.crm_alerts al WHERE al.dedupe_key IN ('demo_confirm:' || k.id, 'demo_reconfirm:' || k.id))
       AND NOT EXISTS (SELECT 1 FROM public.booking_work_actions a JOIN public.ops_work_cards w ON w.id = a.card_id
                        WHERE a.booking_id = k.id AND w.status <> 'done' AND w.archived_at IS NULL AND p_dry_run IS DISTINCT FROM false)
  LOOP
    v_older := v_older + 1;
    IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
    PERFORM public.crm_4847_demo_steps_sync(r.booking_id);
    SELECT COALESCE(array_agg(al.dedupe_key), ARRAY[]::text[]) INTO v_keys FROM public.crm_alerts al
     WHERE al.dedupe_key IN ('demo_confirm:' || r.booking_id, 'demo_reconfirm:' || r.booking_id);
    INSERT INTO public.crm_4847_move_items (run_id, action, booking_id, record_id, alert_keys)
    VALUES (v_run, 'steps_added', r.booking_id, r.record_id, v_keys);
  END LOOP;

  IF v_run IS NOT NULL THEN
    UPDATE public.crm_4847_move_runs SET counts = jsonb_build_object('open_cards', v_open, 'moved', v_move, 'no_host_card', v_no_card,
           'left_with_a_person', v_busy, 'cards_with_new_steps', v_steps, 'older_bookings_with_steps', v_older)
     WHERE id = v_run;
    PERFORM public.crm_4847_audit(v_actor, 'crm.move_demo_cards', 'crm_4847_move_run', v_run::text,
      (SELECT counts FROM public.crm_4847_move_runs WHERE id = v_run), 'Data move: demo Work cards to their host cards');
  END IF;
  RETURN jsonb_build_object('dry_run', p_dry_run IS DISTINCT FROM false, 'run_id', v_run, 'open_cards', v_open, 'moved', v_move,
                            'no_host_card', v_no_card, 'left_with_a_person', v_busy, 'older_bookings_with_steps', v_older);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_move_demo_cards(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_move_demo_cards(boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Leads into cards (Spec §6 step 8)
-- ---------------------------------------------------------------------------
-- The identifiers a lead brings (value and match key): its email, and the phone of any booking it made.
CREATE FUNCTION public.crm_4847_lead_idents(p_lead uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_array(jsonb_build_object('kind', 'email', 'value', l.email_key, 'value_key', public.crm_ident_key('email', l.email_key)))
         || COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('kind', 'phone', 'value', k.phone_e164,
                                                                   'value_key', public.crm_ident_key('phone', k.phone_e164)))
                        FROM public.lead_events e JOIN public.book_call_leads k ON k.id = e.source_id
                       WHERE e.lead_id = l.id AND e.source_table = 'book_call_leads' AND k.phone_e164 IS NOT NULL), '[]'::jsonb)
    FROM public.leads l WHERE l.id = p_lead
$$;
REVOKE ALL ON FUNCTION public.crm_4847_lead_idents(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_4847_lead_idents(uuid) TO service_role;

-- A dry run counts and lists what is unclear; the real run links one-match leads, makes a New lead card
-- (no owner: Up for grabs, source inbound) for no-match leads, and lists the rest to link by hand.
-- Host and creator leads only (Locals and Explorers have no card), never test leads.
CREATE FUNCTION public.crm_4847_match_leads(p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_run uuid; l public.leads; v_pipe text; v_m jsonb; v_n integer; v_res jsonb; v_rec uuid; v_name text; v_ids jsonb;
        v_link integer := 0; v_make integer := 0; v_unclear integer := 0; v_list jsonb := '[]'::jsonb; v_seen integer := 0;
BEGIN
  v_actor := public.crm_4847_move_admin();
  IF NOT COALESCE(p_dry_run, true) THEN
    INSERT INTO public.crm_4847_move_runs (kind, counts, actor_email) VALUES ('leads', '{}'::jsonb, v_actor) RETURNING id INTO v_run;
  END IF;
  FOR l IN SELECT * FROM public.leads x WHERE x.crm_record_id IS NULL AND NOT x.is_test AND x.primary_label IN ('host','creator')
            ORDER BY x.first_seen_at, x.id LOOP
    v_seen := v_seen + 1;
    v_pipe := CASE l.primary_label WHEN 'creator' THEN 'creators' ELSE 'hosts' END;
    v_m := public.crm_identifier_matches(v_pipe, public.crm_4847_lead_idents(l.id), NULL);
    v_n := jsonb_array_length(v_m);
    IF v_n = 1 THEN
      v_link := v_link + 1;
      IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
      v_rec := (v_m->0->'record'->>'id')::uuid;
      UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now() WHERE id = l.id;
      INSERT INTO public.crm_4847_move_items (run_id, action, record_id, lead_id) VALUES (v_run, 'lead_linked', v_rec, l.id);
    ELSIF v_n = 0 THEN
      v_make := v_make + 1;
      IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
      v_name := COALESCE(NULLIF(btrim(l.name), ''), split_part(l.email_key, '@', 1));
      SELECT jsonb_agg(jsonb_build_object('kind', e->>'kind', 'value', e->>'value')) INTO v_ids
        FROM jsonb_array_elements(public.crm_4847_lead_idents(l.id)) e;
      v_res := public.crm_record_create_core(v_pipe, jsonb_build_object('name', v_name, 'source', 'inbound', 'channel', 'email',
                 'contact', l.email_key, 'owners', '[]'::jsonb, 'identifiers', v_ids), v_actor, NULL);
      IF v_res->>'status' = 'duplicate' AND v_res->>'reason' = 'name' THEN
        v_res := public.crm_record_create_core(v_pipe, jsonb_build_object('name', left(format('%s (%s)', v_name, l.email_key), 160),
                   'source', 'inbound', 'channel', 'email', 'contact', l.email_key, 'owners', '[]'::jsonb,
                   'identifiers', v_ids), v_actor, NULL);
      END IF;
      IF v_res->>'status' <> 'created' THEN
        -- Taken another way (a match by name only): listed to link by hand.
        v_make := v_make - 1; v_unclear := v_unclear + 1;
        v_list := v_list || jsonb_build_array(jsonb_build_object('lead_id', l.id, 'name', l.name, 'pipeline', v_pipe,
                     'why', 'A card with this name exists', 'matches', COALESCE(jsonb_build_array(v_res->'existing'), '[]'::jsonb)));
        CONTINUE;
      END IF;
      v_rec := (v_res->'record'->>'id')::uuid;
      UPDATE public.crm_records SET source_detail = jsonb_build_object('lead_id', l.id, 'data_move', '#4847') WHERE id = v_rec;
      UPDATE public.leads SET crm_record_id = v_rec, crm_pipeline = v_pipe, updated_at = now() WHERE id = l.id;
      INSERT INTO public.crm_4847_move_items (run_id, action, record_id, lead_id) VALUES (v_run, 'card_made', v_rec, l.id);
    ELSE
      v_unclear := v_unclear + 1;
      v_list := v_list || jsonb_build_array(jsonb_build_object('lead_id', l.id, 'name', l.name, 'pipeline', v_pipe,
                   'why', format('%s cards match', v_n),
                   'matches', (SELECT jsonb_agg(jsonb_build_object('id', m->'record'->>'id', 'name', m->'record'->>'name')) FROM jsonb_array_elements(v_m) m)));
    END IF;
  END LOOP;
  IF v_run IS NOT NULL THEN
    UPDATE public.crm_4847_move_runs SET counts = jsonb_build_object('leads', v_seen, 'linked', v_link, 'cards_made', v_make, 'unclear', v_unclear)
     WHERE id = v_run;
    PERFORM public.crm_4847_audit(v_actor, 'crm.match_leads', 'crm_4847_move_run', v_run::text,
      (SELECT counts FROM public.crm_4847_move_runs WHERE id = v_run), 'Data move: Leads into cards');
  END IF;
  RETURN jsonb_build_object('dry_run', p_dry_run IS DISTINCT FROM false, 'run_id', v_run, 'leads', v_seen, 'linked', v_link,
                            'cards_made', v_make, 'unclear', v_unclear, 'to_link', v_list);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_match_leads(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_match_leads(boolean) TO authenticated, service_role;

-- A person links an unclear lead to the card it belongs to (one of its pipeline's live cards).
CREATE FUNCTION public.crm_4847_lead_link(p_lead uuid, p_record uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text; l public.leads; c public.crm_records; v_pipe text;
BEGIN
  v_actor := public.crm_4847_review_person();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO l FROM public.leads x WHERE x.id = p_lead FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That lead is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF l.crm_record_id IS NOT NULL THEN
    RAISE EXCEPTION 'already_linked: This lead is linked to a card already.' USING ERRCODE = '22023';
  END IF;
  v_pipe := CASE l.primary_label WHEN 'creator' THEN 'creators' WHEN 'host' THEN 'hosts' END;
  SELECT * INTO c FROM public.crm_records r WHERE r.id = p_record AND r.deleted_at IS NULL AND r.archived_at IS NULL;
  IF NOT FOUND OR v_pipe IS NULL OR c.pipeline <> v_pipe THEN
    RAISE EXCEPTION 'wrong_card: Link a host lead to a Hosts card, a creator lead to a Creators card.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.leads SET crm_record_id = c.id, crm_pipeline = v_pipe, updated_at = now() WHERE id = l.id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (c.id, 'note', v_actor, 'data_move', left('Lead linked to this card. ' || v_reason, 4000), clock_timestamp(), clock_timestamp(), v_pipe);
  PERFORM public.crm_4847_audit(v_actor, 'crm.lead_link', 'crm_record', c.id::text, jsonb_build_object('lead_id', l.id), v_reason);
  RETURN jsonb_build_object('lead_id', l.id, 'record_id', c.id, 'pipeline', v_pipe);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_lead_link(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_lead_link(uuid, uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. The runs and their undo
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.crm_4847_move_runs() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'counts', r.counts, 'at', r.at,
                                                       'by', public.ops_name(r.actor_email), 'undone_at', r.undone_at,
                                                       'undone_by', CASE WHEN r.undone_by IS NOT NULL THEN public.ops_name(r.undone_by) END)
                                    ORDER BY r.at DESC)
                     FROM public.crm_4847_move_runs r), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_move_runs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_move_runs() TO authenticated, service_role;

-- Undo a run: Work cards reopen as they were, the steps it added clear, links come off, cards it made
-- are archived (never deleted). A card a person changed since is left and counted.
CREATE FUNCTION public.crm_4847_move_undo(p_run uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; v_reason text; run public.crm_4847_move_runs; it public.crm_4847_move_items; c public.ops_work_cards;
        v_now timestamptz := clock_timestamp(); v_reopened integer := 0; v_left integer := 0; v_cleared integer := 0;
        v_unlinked integer := 0; v_archived integer := 0; v_n integer;
BEGIN
  v_actor := public.crm_4847_move_admin();
  v_reason := public.crm_4847_reason(p_reason);
  SELECT * INTO run FROM public.crm_4847_move_runs r WHERE r.id = p_run FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That run is not here.' USING ERRCODE = 'P0002'; END IF;
  IF run.undone_at IS NOT NULL THEN RAISE EXCEPTION 'already_undone: This run was undone already.' USING ERRCODE = '22023'; END IF;
  FOR it IN SELECT * FROM public.crm_4847_move_items i WHERE i.run_id = p_run ORDER BY i.id LOOP
    IF cardinality(it.alert_keys) > 0 THEN
      UPDATE public.crm_alerts al SET cleared_at = v_now, cleared_by = v_actor, clear_reason = left('Data move undone: ' || v_reason, 300)
       WHERE al.dedupe_key = ANY (it.alert_keys) AND al.cleared_at IS NULL;
      GET DIAGNOSTICS v_n = ROW_COUNT; v_cleared := v_cleared + v_n;
    END IF;
    IF it.action = 'card_closed' THEN
      SELECT * INTO c FROM public.ops_work_cards w WHERE w.id = it.card_id FOR UPDATE;
      IF NOT FOUND OR c.status <> 'done' OR c.closed_by IS DISTINCT FROM run.actor_email OR c.close_kind <> 'system'
         OR c.close_reason NOT LIKE 'Moved to the host card%' THEN
        v_left := v_left + 1; CONTINUE;
      END IF;
      UPDATE public.ops_work_cards w SET status = it.before->>'status', status_id = (it.before->>'status_id')::uuid,
             close_kind = NULL, close_reason = NULL, result = NULL, closed_at = NULL, closed_by = NULL, closed_via = NULL,
             revision = w.revision + 1, updated_by = v_actor, updated_via = 'system', updated_at = v_now
       WHERE w.id = c.id;
      PERFORM public.ops_card_event(c.id, v_actor, 'system', 'reopened', left('Data move undone: back on the board. ' || v_reason, 2000),
                                    public.ops_card_snapshot(c.id), public.ops_card_snapshot(c.id), c.revision, c.revision + 1);
      INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
      VALUES (it.record_id, 'note', v_actor, 'data_move', left(format('Demo Work card #%s reopened: the data move was undone. %s', c.number, v_reason), 4000),
              v_now, v_now, 'hosts');
      v_reopened := v_reopened + 1;
    ELSIF it.action = 'lead_linked' THEN
      UPDATE public.leads SET crm_record_id = NULL, crm_pipeline = NULL, updated_at = now() WHERE id = it.lead_id AND crm_record_id = it.record_id;
      GET DIAGNOSTICS v_n = ROW_COUNT; v_unlinked := v_unlinked + v_n;
    ELSIF it.action = 'card_made' THEN
      UPDATE public.leads SET crm_record_id = NULL, crm_pipeline = NULL, updated_at = now() WHERE id = it.lead_id AND crm_record_id = it.record_id;
      GET DIAGNOSTICS v_n = ROW_COUNT; v_unlinked := v_unlinked + v_n;
      UPDATE public.crm_records SET archived_at = v_now, archived_by = v_actor, archived_reason = left('Data move undone: ' || v_reason, 300)
       WHERE id = it.record_id AND archived_at IS NULL AND deleted_at IS NULL;
      GET DIAGNOSTICS v_n = ROW_COUNT; v_archived := v_archived + v_n;
    END IF;
  END LOOP;
  UPDATE public.crm_4847_move_runs SET undone_at = v_now, undone_by = v_actor, undo_reason = v_reason WHERE id = p_run;
  PERFORM public.crm_4847_audit(v_actor, 'crm.move_undo', 'crm_4847_move_run', p_run::text,
    jsonb_build_object('kind', run.kind, 'reopened', v_reopened, 'left', v_left, 'steps_cleared', v_cleared,
                       'unlinked', v_unlinked, 'archived', v_archived), v_reason);
  RETURN jsonb_build_object('run_id', p_run, 'kind', run.kind, 'reopened', v_reopened, 'left', v_left, 'steps_cleared', v_cleared,
                            'unlinked', v_unlinked, 'archived', v_archived);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_move_undo(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_4847_move_undo(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. Self-check: no policy, no grant to anon or authenticated on the new tables; no card moved.
-- ---------------------------------------------------------------------------
DO $chk$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename IN ('crm_review_events','crm_4847_move_runs','crm_4847_move_items');
  IF v_n > 0 THEN RAISE EXCEPTION 'issue 4847 M18 self-check: % policy(ies) on the new tables', v_n; END IF;
  SELECT count(*) INTO v_n FROM information_schema.role_table_grants g
   WHERE g.table_schema = 'public' AND g.table_name IN ('crm_review_events','crm_4847_move_runs','crm_4847_move_items')
     AND g.grantee IN ('anon','authenticated','PUBLIC');
  IF v_n > 0 THEN RAISE EXCEPTION 'issue 4847 M18 self-check: % grant(s) to anon or authenticated', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.crm_records r JOIN public.crm_record_pipelines x ON x.record_id = r.id AND x.is_home
   WHERE r.deleted_at IS NULL AND x.stage IS DISTINCT FROM r.stage;
  IF v_n > 0 THEN RAISE EXCEPTION 'issue 4847 M18 self-check: % home row(s) disagree with their card', v_n; END IF;
END;
$chk$;

COMMIT;
