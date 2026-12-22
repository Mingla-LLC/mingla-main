-- Issue #4847: cards made from a Host brand are labelled host_app, so the tidy-up job (ops_reconcile) runs again.
--
-- What broke: M60 (20290308104847_issue_4847_m60_card_links_graded.sql) added the deferred constraint trigger
-- card_made_graded_check, which refuses at COMMIT any card whose source is a product lead source ('inbound' among
-- them) unless it has a main ICP, a city and a grade. ops_reconcile (pg_cron, every 10 min) calls
-- ops_brand_autolink -> ops_brand_autolink_one, which made a hosts card for a new brand with source 'inbound' and no
-- grade. The check fired at COMMIT and rolled back the whole ops_reconcile transaction (its inner EXCEPTION blocks
-- cannot catch a deferred check), so sprint rollover, claim expiry, expected-event linking, promo gating and brand
-- cards all stopped from 2026-12-21 08:37 UTC.
--
-- The fix at the source: a card made automatically from a Host brand is not an inbound lead. It is labelled with the
-- existing source 'host_app' (already in crm_records_source_check and crm_vocab, and not in the guard's list). The
-- grade guard is unchanged for real leads. Existing cards are not relabelled (the guard is INSERT-only).
--
-- This file CREATE OR REPLACEs ops_brand_autolink_one exactly as M27 (20290115064847_issue_4847_m27_card_links_and_duplicates.sql)
-- left it, with one change: 'source', 'inbound' -> 'source', 'host_app'. SECURITY DEFINER and search_path are as M27;
-- CREATE OR REPLACE keeps the existing grants.
--
-- invariant I-4847-AUTO-BRAND-CARD-NOT-A-LEAD: cards ops_brand_autolink makes are source host_app, so the inbound grade guard never cancels ops_reconcile
-- Enforced by: supabase/migrations/__tests__/issue_4847_ops_reconcile_host_app_cards.implementor.pg17.test.sql
--
-- Rollback: re-run the ops_brand_autolink_one definition from 20290115064847_issue_4847_m27_card_links_and_duplicates.sql
-- (that brings back the failure while M60's guard stands).

-- #4847: ops_brand_autolink_one (M27's body; the card it makes is source host_app).
CREATE OR REPLACE FUNCTION public.ops_brand_autolink_one(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  c_actor constant text := 'system@usemingla.com';
  m jsonb; v_rec public.crm_records; v_res jsonb; v_boss text := public.ops_owner_email(); v_name text; v_kind text; v_names text;
  v_reask boolean;
BEGIN
  -- #3980 W4 rework: one brand at a time. A second caller for the same brand
  -- (two confirms, or a confirm and the cron) waits here until the first
  -- commits, then reads the brand again: it sees the host card the first one
  -- made, never makes a stray pick card beside it.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ops_brand_autolink:' || p_brand_id, 0));
  m := public.ops_brand_match(p_brand_id);
  -- A link is decided again once the card is locked, so a change made a
  -- moment earlier is never written over.
  IF m->>'status' IN ('link', 'reopen') THEN
    PERFORM 1 FROM public.crm_records c WHERE c.id = (m->'record'->>'id')::uuid FOR UPDATE;
    m := public.ops_brand_match(p_brand_id);
  END IF;
  v_name := m->'brand'->>'name';
  v_kind := m->>'matched';
  CASE m->>'status'
  WHEN 'gone', 'has_card' THEN
    RETURN jsonb_build_object('status', m->>'status');
  WHEN 'decided' THEN
    RETURN jsonb_build_object('status', 'decided', 'card_id', m->>'card_id', 'closed_by', m->>'closed_by', 'closed_at', m->>'closed_at');
  WHEN 'reopen' THEN
    v_res := public.ops_brand_card_ask('brand_lost:' || p_brand_id, jsonb_build_object(
      'title', left(format('Reopen %s? %s signed up on Mingla', m->'record'->>'name', v_name), 160),
      'instructions', left(format('%s signed up on Mingla with the same %s as %s, which is Lost. Reopen that card and link the brand if it is the same host, or leave it Lost and add a new card.',
                                  v_name, v_kind, m->'record'->>'name'), 4000),
      'done_means', left(format('%s is linked to a host card, or it is decided that %s stays Lost.', v_name, m->'record'->>'name'), 300),
      'owners', CASE WHEN v_boss IS NOT NULL THEN jsonb_build_array(v_boss) ELSE '[]'::jsonb END, 'watchers', '[]'::jsonb,
      'due_on', public.ops_today(NULL) + 1,
      'links', jsonb_build_array(jsonb_build_object('kind', 'brand', 'id', p_brand_id), jsonb_build_object('kind', 'host', 'id', m->'record'->>'id'))),
      NULL);
    RETURN jsonb_build_object('status', 'ask_reopen', 'card', v_res);
  WHEN 'link' THEN
    SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = (m->'record'->>'id')::uuid;
    IF v_rec.brand_id IS NOT NULL AND v_rec.brand_id <> p_brand_id THEN
      -- #4847 M27: the card already has a brand; this one is added beside it (source auto). It becomes the
      -- main brand only when it has a public listing and the main one does not (crm_links_add_core).
      PERFORM public.crm_links_add_core(v_rec.id, 'brand', p_brand_id, 'auto', c_actor, 'system',
        left(format('Brand %s linked by itself as another brand on this card: same %s as this card.', v_name, v_kind), 4000));
    ELSE
    UPDATE public.crm_records SET brand_id = p_brand_id, updated_by = c_actor, updated_at = clock_timestamp() WHERE id = v_rec.id;
    INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body)
    VALUES (v_rec.id, 'note', NULL, 'system',
            left(format('Brand %s linked by itself: same %s as this card.', v_name, v_kind), 4000));
    PERFORM public.crm_apply_brand_link(v_rec.id);
    END IF;
    PERFORM public.ops_log_write(c_actor, 'system', 'brand_linked', 'info', NULL, 'crm_record', v_rec.id,
      format('Brand %s linked by itself to %s: same %s.', v_name, v_rec.name, v_kind),
      jsonb_build_object('brand_id', p_brand_id, 'matched', m->>'match_kind'));
    RETURN jsonb_build_object('status', 'linked', 'record_id', v_rec.id);
  WHEN 'create' THEN
    v_res := public.crm_record_create_core('hosts',
      jsonb_strip_nulls(jsonb_build_object('name', m->>'card_name', 'brand_id', p_brand_id, 'source', 'host_app', 'owners', '[]'::jsonb,
                                           'contact', m->>'contact')), c_actor, NULL);
    IF v_res->>'status' = 'created' THEN
      PERFORM public.ops_log_write(c_actor, 'system', 'brand_card_added', 'info', NULL, 'crm_record', (v_res->'record'->>'id')::uuid,
        format('New brand on Mingla: %s. Host card made in %s.', v_name, COALESCE(initcap(v_res->>'moved_to'), 'the pipeline')),
        jsonb_build_object('brand_id', p_brand_id));
      RETURN jsonb_build_object('status', 'created', 'record_id', v_res->'record'->'id');
    END IF;
    -- The card could not be made (a card of that name appeared): a person picks.
    m := jsonb_build_object('status', 'pick', 'brand', m->'brand', 'how', 'name', 'names', NULL, 'reask', false, 'candidates', '[]'::jsonb);
  ELSE
    NULL;
  END CASE;

  v_names := m->>'names';
  v_reask := COALESCE((m->>'reask')::boolean, false);
  v_res := public.ops_brand_card_ask(CASE WHEN v_reask THEN m->>'auto_key' ELSE 'brand_pick:' || p_brand_id END, jsonb_build_object(
    'title', left(CASE WHEN v_reask THEN format('Pick the host card for %s again', v_name)
                       WHEN m->>'how' = 'near' THEN format('Pick the right card for %s', v_name)
                       ELSE format('Pick the host card for %s', v_name) END, 160),
    'instructions', left(CASE WHEN v_reask
      THEN format('%s signed up on Mingla, and a person closed this card before. Since then %s has the same email, phone or handle, so a person decides again and nothing was linked. Link the brand on the right card, or close this card again.', v_name, m->>'new_names')
      WHEN m->>'how' = 'near'
      THEN format('%s signed up on Mingla. These host cards have %s, so nothing was linked: %s. Link the brand on the right card, or add a new card.', v_name, m->>'near_words', v_names)
      WHEN v_names IS NOT NULL
      THEN format('%s signed up on Mingla. These host cards share its email or phone: %s. Link the brand on the right card, or add a new card.', v_name, v_names)
      ELSE format('%s signed up on Mingla, and a host card with that name already exists. Link the brand on the right card, or add a new card.', v_name) END, 4000),
    'done_means', left(format('%s is linked to one host card.', v_name), 300),
    'owners', CASE WHEN v_boss IS NOT NULL THEN jsonb_build_array(v_boss) ELSE '[]'::jsonb END, 'watchers', '[]'::jsonb,
    'due_on', public.ops_today(NULL) + 1,
    'links', jsonb_build_array(jsonb_build_object('kind', 'brand', 'id', p_brand_id))
             || COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', 'host', 'id', c->>'id') ORDER BY c->>'id')
                            FROM jsonb_array_elements(COALESCE(m->'candidates', '[]'::jsonb)) c), '[]'::jsonb)),
    CASE WHEN v_reask THEN (m->>'card_id')::uuid END);
  RETURN jsonb_build_object('status', 'pick', 'card', v_res, 'reask', v_reask);
END;
$function$;
