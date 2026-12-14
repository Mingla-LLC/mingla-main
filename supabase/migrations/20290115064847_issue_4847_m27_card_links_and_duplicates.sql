-- #4847 M27: many brands and places on one card, and a way to flag and resolve possible duplicates.
--
--   crm_record_links                      every brand and place linked to a card (kind brand | place), one of
--                                         each kind marked main. crm_records.brand_id / place_id stay and always
--                                         hold the MAIN link, so every reader of them (stage rule, Live, reports,
--                                         the brand plan, the agents' connector) works as before.
--   crm_4847_links_sync (trigger)        a writer that sets brand_id / place_id the old way (update_records,
--                                         the brand autolink, review, a person on an older screen) keeps the
--                                         links in step: the new value becomes the main link, the old main is
--                                         taken off; clearing it promotes the next link (a brand with a public
--                                         listing first). The new RPCs below switch the trigger off while they
--                                         write (GUC mingla.crm_links_manual).
--   crm_record_link_add / _remove / _set_main
--                                         a person links another brand or place, removes one (with a reason) or
--                                         makes one the main. The main is the first linked; a newly linked brand
--                                         with a public listing becomes main when the main one has none; removing
--                                         the main promotes the next. Whenever the main brand changes the existing
--                                         stage rule (crm_apply_brand_link) runs exactly as for any brand link.
--   ops_brand_autolink_one                a brand that signs up with the details of a card that already has a
--                                         brand is added to it as another brand (source auto), never skipped.
--   crm_record_merge / _unmerge           the duplicate's links move to the kept card (source merge); the undo
--                                         restores them. Two cards with different brands may now be merged (one
--                                         host, two brands); the old brand_conflict refusal is gone.
--   crm_reconcile_live                    an extra brand that gets a public listing becomes the main brand, so
--                                         the card moves to Live as before.
--   crm_record_account_ids                the Mingla accounts a card resolves to (exact email or full phone, as
--                                         the brand autolink matches). crm_links_json lists, read-only, every
--                                         brand those accounts are on the team of (source team, with the role).
--   crm_duplicate_candidates              possible duplicates: a shared email or phone, the same Mingla account
--                                         through different details, or a similar name; never a pair a person
--                                         marked "not a duplicate". A shared brand or place is NOT a reason (a
--                                         brand has many hosts on its team; a host is on many brands).
--   crm_duplicate_dismissals              "not a duplicate", with a required reason. crm_duplicate_dismiss /
--                                         _undismiss (people only).
--   crm_record_get                        links is now the list of every brand and place: the linked ones and,
--                                         read-only, the brands whose team the card's account is on (also_on:
--                                         other live cards linked to the same one), and duplicates the open
--                                         possible duplicates of the card.
--
-- Invariant I-CRM-MAIN-LINK-MIRRORS-COLUMN (#4847): crm_records.brand_id / place_id always equal the
--   card's active main link of that kind (or NULL when it has none of that kind); every change to the main brand
--   runs crm_apply_brand_link. Tests: issue_4847_card_links_duplicates.implementor.pg17.test.sql.
-- Invariant I-CRM-DUPLICATE-DISMISSAL-HIDES-PAIR (#4847): a pair marked "not a duplicate" is never
--   offered again by crm_duplicate_pairs or the card's duplicates list, until a person takes the mark off.
--
-- Probe M27:
--   before: select to_regclass('public.crm_record_links');                                    -- null
--   after:  select count(*) = (select count(*) from crm_records where brand_id is not null)
--             from crm_record_links where kind = 'brand' and is_main and removed_at is null;  -- true
-- Rollback: DROP TRIGGER crm_4847_links_sync_ins, crm_4847_links_sync_upd ON crm_records; DROP FUNCTION
--   crm_record_link_add(uuid, text, uuid, text), crm_record_link_remove(uuid, uuid, text), crm_record_link_set_main(uuid,
--   uuid), crm_duplicate_dismiss(uuid, uuid, text), crm_duplicate_undismiss(uuid, uuid) and the crm_links_* helpers;
--   restore crm_record_get, crm_duplicate_pairs, crm_record_merge, crm_record_unmerge, crm_reconcile_live,
--   ops_brand_match, ops_brand_autolink_one and ops_brand_host_record from M26's state; DROP TABLE
--   crm_duplicate_dismissals, crm_record_links.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── tables ─────────────────────────────
CREATE TABLE public.crm_record_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('brand', 'place')),
  brand_id uuid,
  place_id uuid,
  is_main boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'hand' CHECK (source IN ('hand', 'auto', 'merge')),
  linked_by text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  request_key text CHECK (request_key IS NULL OR request_key ~ '^[A-Za-z0-9_-]{8,70}$'),
  removed_at timestamptz,
  removed_by text,
  removed_reason text CHECK (removed_reason IS NULL OR char_length(removed_reason) <= 300),
  CONSTRAINT crm_record_links_target CHECK (
    (kind = 'brand' AND brand_id IS NOT NULL AND place_id IS NULL)
    OR (kind = 'place' AND place_id IS NOT NULL AND brand_id IS NULL)),
  CONSTRAINT crm_record_links_removed_not_main CHECK (removed_at IS NULL OR NOT is_main));
CREATE UNIQUE INDEX crm_record_links_active_uniq
  ON public.crm_record_links (record_id, kind, COALESCE(brand_id, place_id)) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX crm_record_links_one_main
  ON public.crm_record_links (record_id, kind) WHERE removed_at IS NULL AND is_main;
CREATE INDEX crm_record_links_brand ON public.crm_record_links (brand_id) WHERE removed_at IS NULL AND brand_id IS NOT NULL;
CREATE INDEX crm_record_links_place ON public.crm_record_links (place_id) WHERE removed_at IS NULL AND place_id IS NOT NULL;
CREATE UNIQUE INDEX crm_record_links_request_key ON public.crm_record_links (linked_by, request_key) WHERE request_key IS NOT NULL;

CREATE TABLE public.crm_duplicate_dismissals (
  a_id uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  b_id uuid NOT NULL REFERENCES public.crm_records(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 300),
  dismissed_by text NOT NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (a_id, b_id),
  CHECK (a_id < b_id));
CREATE INDEX crm_duplicate_dismissals_b ON public.crm_duplicate_dismissals (b_id);

ALTER TABLE public.crm_record_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_duplicate_dismissals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_record_links, public.crm_duplicate_dismissals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_record_links, public.crm_duplicate_dismissals TO service_role;

-- Backfill: today's one brand and one place per card become each card's main link.
INSERT INTO public.crm_record_links (record_id, kind, brand_id, is_main, source, linked_by, linked_at)
SELECT c.id, 'brand', c.brand_id, true, 'hand', COALESCE(c.updated_by, c.created_by, 'system'), COALESCE(c.updated_at, c.created_at, now())
  FROM public.crm_records c WHERE c.brand_id IS NOT NULL;
INSERT INTO public.crm_record_links (record_id, kind, place_id, is_main, source, linked_by, linked_at)
SELECT c.id, 'place', c.place_id, true, 'hand', COALESCE(c.updated_by, c.created_by, 'system'), COALESCE(c.updated_at, c.created_at, now())
  FROM public.crm_records c WHERE c.place_id IS NOT NULL;

-- ───────────────────────────── helpers ─────────────────────────────
-- The name of a linked brand or place (NULL when it is gone).
CREATE FUNCTION public.crm_link_target_name(p_kind text, p_target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE p_kind
    WHEN 'brand' THEN (SELECT b.name FROM public.brands b WHERE b.id = p_target)
    WHEN 'place' THEN (SELECT p.name FROM public.place_pool p WHERE p.id = p_target) END
$$;

-- The link that should be main next: for a brand, one with a public listing first; then the oldest.
CREATE FUNCTION public.crm_links_next_main(p_record uuid, p_kind text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.id FROM public.crm_record_links l
   WHERE l.record_id = p_record AND l.kind = p_kind AND l.removed_at IS NULL
   ORDER BY l.is_main DESC,
            CASE WHEN l.kind = 'brand' AND public.crm_brand_is_live(l.brand_id) THEN 0 ELSE 1 END,
            l.linked_at, l.id
   LIMIT 1
$$;

-- Make p_link the main link of its kind (NULL: none), mirror it into crm_records, and run the brand stage
-- rule when the main brand changed. Returns the stage the card moved to, if any.
CREATE FUNCTION public.crm_links_apply_main(p_record uuid, p_kind text, p_link uuid, p_actor text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_prev text := current_setting('mingla.crm_links_manual', true);
  v_target uuid; r public.crm_records; v_changed boolean := false;
BEGIN
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  UPDATE public.crm_record_links SET is_main = false
   WHERE record_id = p_record AND kind = p_kind AND is_main AND id IS DISTINCT FROM p_link;
  IF p_link IS NOT NULL THEN
    UPDATE public.crm_record_links SET is_main = true WHERE id = p_link AND record_id = p_record AND removed_at IS NULL
    RETURNING COALESCE(brand_id, place_id) INTO v_target;
  END IF;
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record;
  IF p_kind = 'brand' AND r.brand_id IS DISTINCT FROM v_target THEN
    UPDATE public.crm_records SET brand_id = v_target, updated_by = COALESCE(p_actor, updated_by), updated_at = clock_timestamp() WHERE id = p_record;
    v_changed := true;
  ELSIF p_kind = 'place' AND r.place_id IS DISTINCT FROM v_target THEN
    UPDATE public.crm_records SET place_id = v_target, updated_by = COALESCE(p_actor, updated_by), updated_at = clock_timestamp() WHERE id = p_record;
  END IF;
  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev, ''), 'off'), true);
  IF v_changed AND r.pipeline = 'hosts' THEN
    RETURN public.crm_apply_brand_link(p_record);
  END IF;
  RETURN NULL;
END;
$$;

-- Link a brand or place to a card (the card is locked by the caller or here). The first of its kind is
-- main; a brand with a public listing becomes main when the main brand has none. Writes one History line
-- (p_note, or "Linked <name> (<kind>)."). Returns { status, link_id, is_main, moved_to }.
CREATE FUNCTION public.crm_links_add_core(p_record uuid, p_kind text, p_target uuid, p_source text, p_actor text,
                                          p_via text, p_note text DEFAULT NULL, p_request_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  r public.crm_records; v_link public.crm_record_links; v_main public.crm_record_links;
  v_make boolean; v_moved text; v_name text; v_old text; v_now timestamptz := clock_timestamp();
  v_prev text := current_setting('mingla.crm_links_manual', true);
BEGIN
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record FOR UPDATE;
  SELECT * INTO v_link FROM public.crm_record_links l
   WHERE l.record_id = p_record AND l.kind = p_kind AND l.removed_at IS NULL AND COALESCE(l.brand_id, l.place_id) = p_target;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'already_linked', 'link_id', v_link.id, 'is_main', v_link.is_main, 'moved_to', NULL);
  END IF;
  SELECT * INTO v_main FROM public.crm_record_links l
   WHERE l.record_id = p_record AND l.kind = p_kind AND l.removed_at IS NULL AND l.is_main;
  v_make := v_main.id IS NULL
            OR (p_kind = 'brand' AND public.crm_brand_is_live(p_target) AND NOT public.crm_brand_is_live(v_main.brand_id));
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  INSERT INTO public.crm_record_links (record_id, kind, brand_id, place_id, is_main, source, linked_by, linked_at, request_key)
  VALUES (p_record, p_kind, CASE WHEN p_kind = 'brand' THEN p_target END, CASE WHEN p_kind = 'place' THEN p_target END,
          false, p_source, p_actor, v_now, p_request_key)
  RETURNING * INTO v_link;
  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev, ''), 'off'), true);
  v_name := COALESCE(public.crm_link_target_name(p_kind, p_target), 'a Mingla ' || p_kind);
  v_old := CASE WHEN v_main.id IS NOT NULL THEN public.crm_link_target_name(p_kind, COALESCE(v_main.brand_id, v_main.place_id)) END;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', CASE WHEN p_via = 'system' THEN NULL ELSE p_actor END, p_via,
          left(COALESCE(p_note, format('Linked %s (%s).', v_name, p_kind))
               || CASE WHEN v_make AND v_main.id IS NOT NULL
                       THEN format(' It has a public listing, so it is now the main brand; %s stays linked.', COALESCE(v_old, 'the old one'))
                       ELSE '' END, 4000),
          v_now, v_now, r.pipeline);
  IF v_make THEN
    v_moved := public.crm_links_apply_main(p_record, p_kind, v_link.id, p_actor);
  END IF;
  RETURN jsonb_build_object('status', 'linked', 'link_id', v_link.id, 'is_main', v_make, 'moved_to', v_moved);
END;
$$;

-- An extra brand that got a public listing becomes the main brand of a host whose main brand has none
-- (crm_reconcile_live then moves the card to Live as before). Returns how many cards changed.
CREATE FUNCTION public.crm_links_promote_live(p_record_id uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c record; v_link public.crm_record_links; v_n integer := 0; v_prev text; v_now timestamptz;
BEGIN
  FOR c IN
    SELECT x.id, x.brand_id, x.pipeline FROM public.crm_records x
     WHERE x.pipeline = 'hosts' AND x.deleted_at IS NULL AND x.archived_at IS NULL
       AND x.stage NOT IN ('live', 'lost', 'first_sale', 'selling')
       AND (p_record_id IS NULL OR x.id = p_record_id)
       AND EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = x.id AND l.kind = 'brand'
                      AND l.removed_at IS NULL AND NOT l.is_main)
     ORDER BY x.id
  LOOP
    BEGIN
      IF NOT public.crm_brand_is_live(c.brand_id) THEN
        SELECT l.* INTO v_link FROM public.crm_record_links l
         WHERE l.record_id = c.id AND l.kind = 'brand' AND l.removed_at IS NULL AND NOT l.is_main
           AND public.crm_brand_is_live(l.brand_id)
         ORDER BY l.linked_at, l.id LIMIT 1;
        IF FOUND THEN
          PERFORM 1 FROM public.crm_records k WHERE k.id = c.id FOR UPDATE;
          v_prev := current_setting('mingla.crm_links_manual', true);
          v_now := clock_timestamp();
          PERFORM set_config('mingla.crm_links_manual', 'on', true);
          UPDATE public.crm_record_links SET is_main = false WHERE record_id = c.id AND kind = 'brand' AND is_main;
          UPDATE public.crm_record_links SET is_main = true WHERE id = v_link.id;
          UPDATE public.crm_records SET brand_id = v_link.brand_id, updated_by = 'system', updated_at = v_now WHERE id = c.id;
          PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev, ''), 'off'), true);
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, occurred_at, created_at, pipeline)
          VALUES (c.id, 'note', NULL, 'system',
                  left(format('%s has a public listing, so it is now the main brand.',
                              COALESCE(public.crm_link_target_name('brand', v_link.brand_id), 'A linked brand')), 4000),
                  v_now, v_now, 'hosts');
          v_n := v_n + 1;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'crm_links_promote_live: host % was skipped (% %)', c.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN v_n;
END;
$$;

-- The Mingla accounts (auth users) a card resolves to by its contact details: an email equal to the account's
-- email, or a full international phone number equal to the account's phone. Exact matches only, like the
-- brand autolink (ops_brand_exact_rows): never a near match.
CREATE FUNCTION public.crm_record_account_ids(p_record uuid) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_emails text[]; v_phones text[]; v_ids uuid[] := ARRAY[]::uuid[]; v_more uuid[];
BEGIN
  SELECT array_agg(DISTINCT i.value_key) FILTER (WHERE i.kind = 'email'),
         array_agg(DISTINCT regexp_replace(i.value_key, '\D', '', 'g')) FILTER (WHERE i.kind = 'phone' AND i.value_key LIKE '+%')
    INTO v_emails, v_phones
    FROM public.crm_record_identifiers i WHERE i.record_id = p_record AND i.status = 'ok';
  IF v_emails IS NOT NULL THEN
    SELECT COALESCE(array_agg(u.id), ARRAY[]::uuid[]) INTO v_ids FROM auth.users u WHERE u.email = ANY (v_emails);
  END IF;
  -- auth.users.phone holds digits with no +. A database without that column (a bare test schema) reads emails only.
  IF v_phones IS NOT NULL THEN
    BEGIN
      SELECT COALESCE(array_agg(u.id), ARRAY[]::uuid[]) INTO v_more FROM auth.users u WHERE u.phone = ANY (v_phones);
      v_ids := v_ids || v_more;
    EXCEPTION WHEN undefined_column THEN
      NULL;
    END;
  END IF;
  RETURN ARRAY(SELECT DISTINCT x FROM unnest(v_ids) x ORDER BY 1);
END;
$$;

-- (record, account) for the live cards of a pipeline, by the same matching; with p_record, only the accounts
-- that card resolves to (with every live card that resolves to one of them).
CREATE FUNCTION public.crm_identifier_accounts(p_pipeline text, p_record uuid DEFAULT NULL)
RETURNS TABLE (record_id uuid, user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_users uuid[];
BEGIN
  IF p_record IS NOT NULL THEN
    v_users := public.crm_record_account_ids(p_record);
    IF cardinality(v_users) = 0 THEN RETURN; END IF;
  END IF;
  RETURN QUERY
    SELECT DISTINCT i.record_id, u.id FROM public.crm_record_identifiers i
      JOIN public.crm_records c ON c.id = i.record_id AND c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL
      JOIN auth.users u ON u.email = i.value_key
     WHERE i.kind = 'email' AND i.status = 'ok' AND (v_users IS NULL OR u.id = ANY (v_users));
  -- auth.users.phone holds digits with no +. A database without that column (a bare test schema) reads emails only.
  BEGIN
    RETURN QUERY
      SELECT DISTINCT i.record_id, u.id FROM public.crm_record_identifiers i
        JOIN public.crm_records c ON c.id = i.record_id AND c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL
        JOIN auth.users u ON u.phone = regexp_replace(i.value_key, '\D', '', 'g')
       WHERE i.kind = 'phone' AND i.status = 'ok' AND i.value_key LIKE '+%' AND (v_users IS NULL OR u.id = ANY (v_users));
  EXCEPTION WHEN undefined_column THEN
    NULL;
  END;
END;
$$;

-- Every brand and place on a card, the main one of each kind first. Brands come from the card's links
-- (hand, auto, merge) and, read-only, from Mingla: every brand whose team the card's account is on (source
-- team, with the role). A brand that is both shows once, with both in sources.
CREATE FUNCTION public.crm_links_json(p_record uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_users uuid[] := public.crm_record_account_ids(p_record);
BEGIN
  RETURN (
  WITH team AS (
    SELECT m.brand_id, min(m.role) AS role
      FROM public.brand_team_members m JOIN public.brands b ON b.id = m.brand_id AND b.deleted_at IS NULL
     WHERE m.user_id = ANY (v_users) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     GROUP BY m.brand_id
  ),
  rows_ AS (
    SELECT l.id, l.kind, COALESCE(l.brand_id, l.place_id) AS target_id, l.is_main, l.source, l.linked_by, l.linked_at,
           t.role AS team_role, (t.brand_id IS NOT NULL) AS on_team
      FROM public.crm_record_links l LEFT JOIN team t ON l.kind = 'brand' AND t.brand_id = l.brand_id
     WHERE l.record_id = p_record AND l.removed_at IS NULL
    UNION ALL
    SELECT NULL::uuid, 'brand', t.brand_id, false, 'team', NULL::text, NULL::timestamptz, t.role, true
      FROM team t
     WHERE NOT EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = p_record AND l.removed_at IS NULL
                          AND l.kind = 'brand' AND l.brand_id = t.brand_id)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', x.id, 'kind', x.kind, 'target_id', x.target_id,
      'name', CASE x.kind WHEN 'brand' THEN b.name ELSE p.name END,
      'city', CASE x.kind WHEN 'brand' THEN b.city ELSE p.city END,
      'slug', b.slug,
      'gone', CASE x.kind WHEN 'brand' THEN b.id IS NULL OR b.deleted_at IS NOT NULL ELSE p.id IS NULL OR p.deleted_at IS NOT NULL END,
      'is_live', CASE WHEN x.kind = 'brand' THEN public.crm_brand_is_live(x.target_id) END,
      'is_main', x.is_main, 'source', x.source,
      'sources', CASE WHEN x.source = 'team' THEN '["team"]'::jsonb
                      WHEN x.on_team THEN jsonb_build_array(x.source, 'team') ELSE jsonb_build_array(x.source) END,
      'team_role', x.team_role, 'removable', x.id IS NOT NULL,
      'linked_by', x.linked_by, 'linked_by_name', public.ops_name(x.linked_by), 'linked_at', x.linked_at,
      'also_on', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('record_id', c.id, 'name', c.name, 'stage', c.stage, 'pipeline', c.pipeline)
                         ORDER BY lower(c.name), c.id)
          FROM public.crm_record_links o JOIN public.crm_records c ON c.id = o.record_id
         WHERE o.removed_at IS NULL AND o.kind = x.kind AND o.record_id <> p_record
           AND COALESCE(o.brand_id, o.place_id) = x.target_id
           AND c.deleted_at IS NULL AND c.archived_at IS NULL), '[]'::jsonb))
    ORDER BY CASE x.kind WHEN 'brand' THEN 0 ELSE 1 END, x.is_main DESC, x.linked_at NULLS LAST,
             CASE x.kind WHEN 'brand' THEN b.name ELSE p.name END, x.target_id), '[]'::jsonb)
  FROM rows_ x
  LEFT JOIN public.brands b ON x.kind = 'brand' AND b.id = x.target_id
  LEFT JOIN public.place_pool p ON x.kind = 'place' AND p.id = x.target_id);
END;
$$;

-- Possible duplicates among the live cards of a pipeline (or only the pairs that include p_record): a shared
-- email or phone (rank 1), the same Mingla account reached through different details (rank 2), a similar name
-- (rank 3). A shared brand or place is NOT a reason: a brand has many hosts on its team and a host is on many
-- brands. A pair a person marked "not a duplicate" is left out.
CREATE FUNCTION public.crm_duplicate_candidates(p_pipeline text, p_record uuid DEFAULT NULL)
RETURNS TABLE (a_id uuid, b_id uuid, reason text, rank integer, detail text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH live AS (
    SELECT c.id, c.name_key FROM public.crm_records c
     WHERE c.pipeline = p_pipeline AND c.deleted_at IS NULL AND c.archived_at IS NULL
  ),
  by_ident AS (
    SELECT LEAST(a.record_id, b.record_id) AS a_id, GREATEST(a.record_id, b.record_id) AS b_id,
           'shared_' || a.kind AS reason, 1 AS rank, NULL::text AS detail
      FROM public.crm_record_identifiers a
      JOIN public.crm_record_identifiers b ON b.kind = a.kind AND b.value_key = a.value_key AND b.record_id <> a.record_id
      JOIN live la ON la.id = a.record_id
      JOIN live lb ON lb.id = b.record_id
     WHERE a.status = 'ok' AND b.status = 'ok' AND (p_record IS NULL OR a.record_id = p_record)
  ),
  acct AS MATERIALIZED (
    SELECT x.record_id, x.user_id FROM public.crm_identifier_accounts(p_pipeline, p_record) x
  ),
  by_account AS (
    SELECT LEAST(a.record_id, b.record_id), GREATEST(a.record_id, b.record_id), 'same_account', 2, NULL::text
      FROM acct a JOIN acct b ON b.user_id = a.user_id AND b.record_id <> a.record_id
     WHERE p_record IS NULL OR a.record_id = p_record
  ),
  by_name AS (
    SELECT LEAST(a.id, b.id), GREATEST(a.id, b.id), 'similar_name', 3, NULL::text
      FROM live a JOIN live b ON CASE WHEN p_record IS NULL THEN a.id < b.id ELSE a.id = p_record AND b.id <> a.id END
     WHERE char_length(a.name_key) >= 3 AND char_length(b.name_key) >= 3
       AND (position(a.name_key IN b.name_key) > 0 OR position(b.name_key IN a.name_key) > 0)
  ),
  pairs AS (
    SELECT DISTINCT ON (x.a_id, x.b_id) x.a_id, x.b_id, x.reason, x.rank, x.detail
      FROM (SELECT * FROM by_ident UNION ALL SELECT * FROM by_account UNION ALL SELECT * FROM by_name) x
     ORDER BY x.a_id, x.b_id, x.rank, x.reason
  )
  SELECT p.a_id, p.b_id, p.reason, p.rank, p.detail FROM pairs p
   WHERE NOT EXISTS (SELECT 1 FROM public.crm_duplicate_dismissals d WHERE d.a_id = p.a_id AND d.b_id = p.b_id)
$$;

-- The card's open possible duplicates: [{record_id, name, stage, reason, detail}].
CREATE FUNCTION public.crm_record_duplicates_json(r public.crm_records) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN r.archived_at IS NOT NULL OR r.deleted_at IS NOT NULL THEN '[]'::jsonb ELSE COALESCE((
    SELECT jsonb_agg(jsonb_build_object('record_id', o.id, 'name', o.name, 'stage', o.stage, 'pipeline', o.pipeline,
                                        'reason', p.reason, 'detail', p.detail)
                     ORDER BY p.rank, lower(o.name), o.id)
      FROM public.crm_duplicate_candidates(r.pipeline, r.id) p
      JOIN public.crm_records o ON o.id = CASE WHEN p.a_id = r.id THEN p.b_id ELSE p.a_id END), '[]'::jsonb) END
$$;

REVOKE ALL ON FUNCTION public.crm_record_account_ids(uuid), public.crm_identifier_accounts(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_account_ids(uuid), public.crm_identifier_accounts(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.crm_link_target_name(text, uuid), public.crm_links_next_main(uuid, text),
  public.crm_links_apply_main(uuid, text, uuid, text),
  public.crm_links_add_core(uuid, text, uuid, text, text, text, text, text), public.crm_links_promote_live(uuid),
  public.crm_links_json(uuid), public.crm_duplicate_candidates(text, uuid), public.crm_record_duplicates_json(public.crm_records)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_link_target_name(text, uuid), public.crm_links_next_main(uuid, text),
  public.crm_links_apply_main(uuid, text, uuid, text),
  public.crm_links_add_core(uuid, text, uuid, text, text, text, text, text), public.crm_links_promote_live(uuid),
  public.crm_links_json(uuid), public.crm_duplicate_candidates(text, uuid), public.crm_record_duplicates_json(public.crm_records)
  TO service_role;

-- ───────────────────────────── the sync trigger ─────────────────────────────
-- Writers that set brand_id / place_id the old way: the new value becomes the main link (added if new, source
-- auto for the system), the old main is taken off; clearing it promotes the next link of that kind.
CREATE FUNCTION public.crm_4847_links_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor text; v_src text; k text; v_old uuid; v_new uuid; v_link uuid; v_next public.crm_record_links;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF current_setting('mingla.crm_links_manual', true) = 'on' THEN
    RETURN NEW;
  END IF;
  v_actor := COALESCE(NULLIF(btrim(COALESCE(NEW.updated_by, '')), ''), NEW.created_by, 'system');
  v_src := CASE WHEN v_actor IN ('system', 'system@usemingla.com') THEN 'auto' ELSE 'hand' END;
  FOREACH k IN ARRAY ARRAY['brand', 'place'] LOOP
    IF TG_OP = 'INSERT' THEN
      v_old := NULL;
    ELSE
      v_old := CASE k WHEN 'brand' THEN OLD.brand_id ELSE OLD.place_id END;
    END IF;
    v_new := CASE k WHEN 'brand' THEN NEW.brand_id ELSE NEW.place_id END;
    CONTINUE WHEN v_old IS NOT DISTINCT FROM v_new;
    -- The old main is replaced (or removed).
    IF v_old IS NOT NULL THEN
      UPDATE public.crm_record_links SET is_main = false, removed_at = v_now, removed_by = v_actor,
             removed_reason = CASE WHEN v_new IS NULL THEN 'Link removed' ELSE 'Replaced' END
       WHERE record_id = NEW.id AND kind = k AND removed_at IS NULL AND COALESCE(brand_id, place_id) = v_old;
    END IF;
    UPDATE public.crm_record_links SET is_main = false WHERE record_id = NEW.id AND kind = k AND is_main AND removed_at IS NULL;
    IF v_new IS NOT NULL THEN
      SELECT l.id INTO v_link FROM public.crm_record_links l
       WHERE l.record_id = NEW.id AND l.kind = k AND l.removed_at IS NULL AND COALESCE(l.brand_id, l.place_id) = v_new;
      IF v_link IS NULL THEN
        INSERT INTO public.crm_record_links (record_id, kind, brand_id, place_id, is_main, source, linked_by, linked_at)
        VALUES (NEW.id, k, CASE WHEN k = 'brand' THEN v_new END, CASE WHEN k = 'place' THEN v_new END, true, v_src, v_actor, v_now);
      ELSE
        UPDATE public.crm_record_links SET is_main = true WHERE id = v_link;
      END IF;
      v_link := NULL;
    ELSIF TG_OP = 'UPDATE' THEN
      -- Cleared: the next link of this kind (a brand with a public listing first) becomes main.
      SELECT l.* INTO v_next FROM public.crm_record_links l
       WHERE l.record_id = NEW.id AND l.kind = k AND l.removed_at IS NULL
       ORDER BY CASE WHEN l.kind = 'brand' AND public.crm_brand_is_live(l.brand_id) THEN 0 ELSE 1 END, l.linked_at, l.id
       LIMIT 1;
      IF FOUND THEN
        UPDATE public.crm_record_links SET is_main = true WHERE id = v_next.id;
        IF k = 'brand' THEN NEW.brand_id := v_next.brand_id; ELSE NEW.place_id := v_next.place_id; END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_4847_links_sync() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_4847_links_sync_upd BEFORE UPDATE OF brand_id, place_id ON public.crm_records
  FOR EACH ROW EXECUTE FUNCTION public.crm_4847_links_sync();
CREATE TRIGGER crm_4847_links_sync_ins AFTER INSERT ON public.crm_records
  FOR EACH ROW WHEN (NEW.brand_id IS NOT NULL OR NEW.place_id IS NOT NULL) EXECUTE FUNCTION public.crm_4847_links_sync();

-- ───────────────────────────── the RPCs ─────────────────────────────
-- A person, on a card they may change (not archived, not claimed by someone else).
CREATE FUNCTION public.crm_links_person_card(p_record uuid) RETURNS public.crm_records
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF v.via IS NOT NULL THEN
    RAISE EXCEPTION 'people_only: A person links brands and places in Mingla Admin. An agent sets the main brand with update_records.'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO r FROM public.crm_records c WHERE c.id = p_record AND c.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  IF r.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'archived_card: Unarchive the card first; only cards on the board change their links.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', r.id, v.actor_email, NULL);
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_links_person_card(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_links_person_card(uuid) TO service_role;

CREATE FUNCTION public.crm_links_answer(p_record uuid, p_extra jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p_extra || jsonb_build_object('record', public.crm_record_json(c), 'links', public.crm_links_json(c.id),
                                       'duplicates', public.crm_record_duplicates_json(c))
    FROM public.crm_records c WHERE c.id = p_record
$$;
REVOKE ALL ON FUNCTION public.crm_links_answer(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_links_answer(uuid, jsonb) TO service_role;

-- Link another brand or place to a card.
CREATE FUNCTION public.crm_record_link_add(p_record uuid, p_kind text, p_target uuid, p_request_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; v_prev public.crm_record_links; v_res jsonb;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_kind IS NULL OR p_kind NOT IN ('brand', 'place') THEN
    RAISE EXCEPTION 'invalid_kind: Link a brand or a place.' USING ERRCODE = '22023';
  END IF;
  IF p_request_key IS NOT NULL AND p_request_key !~ '^[A-Za-z0-9_-]{8,70}$' THEN
    RAISE EXCEPTION 'invalid_request_key: Send a request_key of 8 to 70 letters, digits, - or _.' USING ERRCODE = '22023';
  END IF;
  r := public.crm_links_person_card(p_record);
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO v_prev FROM public.crm_record_links l WHERE l.linked_by = v.actor_email AND l.request_key = p_request_key;
    IF FOUND THEN
      IF v_prev.record_id = p_record AND v_prev.kind = p_kind AND COALESCE(v_prev.brand_id, v_prev.place_id) = p_target THEN
        RETURN public.crm_links_answer(p_record, jsonb_build_object('status', 'linked', 'link_id', v_prev.id, 'replayed', true, 'moved_to', NULL));
      END IF;
      RAISE EXCEPTION 'request_key_reused: That request_key was used for another link. Send a new one.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_target IS NULL
     OR (p_kind = 'brand' AND NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_target AND b.deleted_at IS NULL))
     OR (p_kind = 'place' AND NOT EXISTS (SELECT 1 FROM public.place_pool p WHERE p.id = p_target AND p.deleted_at IS NULL)) THEN
    RAISE EXCEPTION '%', format('not_found: That %s is no longer in Mingla.', p_kind) USING ERRCODE = 'P0002';
  END IF;
  v_res := public.crm_links_add_core(p_record, p_kind, p_target, 'hand', v.actor_email, NULL, NULL, p_request_key);
  PERFORM public.crm_audit(v.actor_email, 'crm.link_add', 'crm_record', p_record::text,
    jsonb_build_object('kind', p_kind, 'target_id', p_target, 'link_id', v_res->>'link_id', 'status', v_res->>'status',
                       'is_main', v_res->'is_main', 'moved_to', v_res->>'moved_to'));
  RETURN public.crm_links_answer(p_record, v_res || jsonb_build_object('replayed', false));
END;
$$;

-- Take a brand or place off a card, with a short reason. Removing the main one promotes the next.
CREATE FUNCTION public.crm_record_link_remove(p_record uuid, p_link_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; l public.crm_record_links; v_reason text := btrim(COALESCE(p_reason, ''));
  v_next uuid; v_moved text; v_name text; v_next_name text; v_now timestamptz := clock_timestamp(); v_prev text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF char_length(v_reason) < 1 OR char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'reason_required: Say in a few words why the link comes off (at most 300 characters).' USING ERRCODE = '22023';
  END IF;
  r := public.crm_links_person_card(p_record);
  SELECT * INTO l FROM public.crm_record_links x WHERE x.id = p_link_id AND x.record_id = p_record AND x.removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That link is no longer on this card.' USING ERRCODE = 'P0002';
  END IF;
  v_name := COALESCE(public.crm_link_target_name(l.kind, COALESCE(l.brand_id, l.place_id)), 'a Mingla ' || l.kind);
  v_prev := current_setting('mingla.crm_links_manual', true);
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  UPDATE public.crm_record_links SET removed_at = v_now, removed_by = v.actor_email, removed_reason = left(v_reason, 300), is_main = false
   WHERE id = l.id;
  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev, ''), 'off'), true);
  IF l.is_main THEN
    v_next := public.crm_links_next_main(p_record, l.kind);
    v_next_name := (SELECT public.crm_link_target_name(x.kind, COALESCE(x.brand_id, x.place_id)) FROM public.crm_record_links x WHERE x.id = v_next);
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email,
          left(format('Removed the link to %s (%s): %s', v_name, l.kind, v_reason)
               || CASE WHEN v_next IS NOT NULL THEN format(' %s is now the main %s.', COALESCE(v_next_name, 'Another one'), l.kind) ELSE '' END, 4000),
          v_now, v_now, r.pipeline);
  IF l.is_main THEN
    v_moved := public.crm_links_apply_main(p_record, l.kind, v_next, v.actor_email);
  END IF;
  PERFORM public.crm_audit(v.actor_email, 'crm.link_remove', 'crm_record', p_record::text,
    jsonb_build_object('kind', l.kind, 'target_id', COALESCE(l.brand_id, l.place_id), 'link_id', l.id,
                       'was_main', l.is_main, 'next_main', v_next, 'reason', left(v_reason, 300), 'moved_to', v_moved));
  RETURN public.crm_links_answer(p_record, jsonb_build_object('status', 'removed', 'link_id', l.id, 'next_main', v_next, 'moved_to', v_moved));
END;
$$;

-- Make a linked brand or place the main one (the stage rule runs for a brand, as for any brand link).
CREATE FUNCTION public.crm_record_link_set_main(p_record uuid, p_link_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; r public.crm_records; l public.crm_record_links; v_moved text; v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  r := public.crm_links_person_card(p_record);
  SELECT * INTO l FROM public.crm_record_links x WHERE x.id = p_link_id AND x.record_id = p_record AND x.removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That link is no longer on this card.' USING ERRCODE = 'P0002';
  END IF;
  IF l.is_main THEN
    RETURN public.crm_links_answer(p_record, jsonb_build_object('status', 'unchanged', 'link_id', l.id, 'moved_to', NULL));
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at, pipeline)
  VALUES (p_record, 'note', v.actor_email,
          left(format('Made %s the main %s.', COALESCE(public.crm_link_target_name(l.kind, COALESCE(l.brand_id, l.place_id)), 'a Mingla ' || l.kind), l.kind), 4000),
          v_now, v_now, r.pipeline);
  v_moved := public.crm_links_apply_main(p_record, l.kind, l.id, v.actor_email);
  PERFORM public.crm_audit(v.actor_email, 'crm.link_set_main', 'crm_record', p_record::text,
    jsonb_build_object('kind', l.kind, 'target_id', COALESCE(l.brand_id, l.place_id), 'link_id', l.id, 'moved_to', v_moved));
  RETURN public.crm_links_answer(p_record, jsonb_build_object('status', 'main', 'link_id', l.id, 'moved_to', v_moved));
END;
$$;

-- "Not a duplicate": the pair leaves the duplicates list and both cards' flags, with a reason on both Histories.
CREATE FUNCTION public.crm_duplicate_dismiss(p_a uuid, p_b uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; a public.crm_records; b public.crm_records; v_reason text := btrim(COALESCE(p_reason, ''));
  v_lo uuid := LEAST(p_a, p_b); v_hi uuid := GREATEST(p_a, p_b); v_now timestamptz := clock_timestamp(); v_n integer;
BEGIN
  v_actor := public.crm_4571_person_ctx();
  IF p_a IS NULL OR p_b IS NULL OR p_a = p_b THEN
    RAISE EXCEPTION 'invalid_pair: Pick two different cards.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_reason) < 1 OR char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'reason_required: Say in a few words why they are not the same (at most 300 characters).' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.crm_records c WHERE c.id IN (v_lo, v_hi) ORDER BY c.id FOR UPDATE;
  SELECT * INTO a FROM public.crm_records c WHERE c.id = v_lo AND c.deleted_at IS NULL;
  SELECT * INTO b FROM public.crm_records c WHERE c.id = v_hi AND c.deleted_at IS NULL;
  IF a.id IS NULL OR b.id IS NULL THEN
    RAISE EXCEPTION 'not_found: One of the two cards is no longer here.' USING ERRCODE = 'P0002';
  END IF;
  IF a.pipeline <> b.pipeline THEN
    RAISE EXCEPTION 'invalid_pair: Both cards must be in the same pipeline.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.crm_duplicate_dismissals (a_id, b_id, reason, dismissed_by, dismissed_at)
  VALUES (v_lo, v_hi, left(v_reason, 300), v_actor, v_now) ON CONFLICT (a_id, b_id) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('status', 'already', 'a_id', v_lo, 'b_id', v_hi);
  END IF;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at, pipeline) VALUES
    (a.id, 'note', v_actor, left(format('Marked as not a duplicate of %s: %s', b.name, v_reason), 4000), v_now, v_now, a.pipeline),
    (b.id, 'note', v_actor, left(format('Marked as not a duplicate of %s: %s', a.name, v_reason), 4000), v_now, v_now, b.pipeline);
  PERFORM public.crm_audit(v_actor, 'crm.duplicate_dismiss', 'crm_record', a.id::text,
    jsonb_build_object('a_id', v_lo, 'b_id', v_hi, 'reason', left(v_reason, 300)));
  RETURN jsonb_build_object('status', 'dismissed', 'a_id', v_lo, 'b_id', v_hi);
END;
$$;

-- Take the "not a duplicate" mark off again (the Undo after a dismiss).
CREATE FUNCTION public.crm_duplicate_undismiss(p_a uuid, p_b uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor text; d public.crm_duplicate_dismissals; a public.crm_records; b public.crm_records; v_now timestamptz := clock_timestamp();
BEGIN
  v_actor := public.crm_4571_person_ctx();
  DELETE FROM public.crm_duplicate_dismissals x WHERE x.a_id = LEAST(p_a, p_b) AND x.b_id = GREATEST(p_a, p_b) RETURNING * INTO d;
  IF d.a_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_dismissed');
  END IF;
  SELECT * INTO a FROM public.crm_records c WHERE c.id = d.a_id;
  SELECT * INTO b FROM public.crm_records c WHERE c.id = d.b_id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at, pipeline) VALUES
    (a.id, 'note', v_actor, left(format('Took off the "not a duplicate" mark with %s.', b.name), 4000), v_now, v_now, a.pipeline),
    (b.id, 'note', v_actor, left(format('Took off the "not a duplicate" mark with %s.', a.name), 4000), v_now, v_now, b.pipeline);
  PERFORM public.crm_audit(v_actor, 'crm.duplicate_undismiss', 'crm_record', a.id::text, jsonb_build_object('a_id', d.a_id, 'b_id', d.b_id));
  RETURN jsonb_build_object('status', 'undismissed', 'a_id', d.a_id, 'b_id', d.b_id);
END;
$$;

REVOKE ALL ON FUNCTION public.crm_record_link_add(uuid, text, uuid, text), public.crm_record_link_remove(uuid, uuid, text),
  public.crm_record_link_set_main(uuid, uuid), public.crm_duplicate_dismiss(uuid, uuid, text), public.crm_duplicate_undismiss(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_record_link_add(uuid, text, uuid, text), public.crm_record_link_remove(uuid, uuid, text),
  public.crm_record_link_set_main(uuid, uuid), public.crm_duplicate_dismiss(uuid, uuid, text), public.crm_duplicate_undismiss(uuid, uuid)
  TO authenticated, service_role;

-- ───────────────────────────── the duplicate pairs list ─────────────────────────────
CREATE OR REPLACE FUNCTION public.crm_duplicate_pairs(p_pipeline text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v record; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_pipeline IS NULL OR p_pipeline NOT IN ('hosts', 'creators') THEN
    RAISE EXCEPTION 'invalid_pipeline: Use hosts or creators.' USING ERRCODE = '22023';
  END IF;
  -- #4847 M27: the pairs come from crm_duplicate_candidates (a shared brand or place first; never a pair marked
  -- "not a duplicate"); each row names the shared brand or place in detail.
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(jsonb_build_object('reason', p.reason, 'detail', p.detail,
                    'a', public.crm_record_lite_json(ca) || jsonb_build_object('touch_count',
                         (SELECT count(*) FROM public.crm_activity t WHERE t.record_id = ca.id AND t.kind = 'touch'), 'created_at', ca.created_at),
                    'b', public.crm_record_lite_json(cb) || jsonb_build_object('touch_count',
                         (SELECT count(*) FROM public.crm_activity t WHERE t.record_id = cb.id AND t.kind = 'touch'), 'created_at', cb.created_at))
                  ORDER BY p.rank, lower(ca.name), lower(cb.name)) FILTER (WHERE p.n <= 200), '[]'::jsonb)
    INTO v_total, v_rows
    FROM (SELECT x.*, row_number() OVER (ORDER BY x.rank, x.a_id, x.b_id) AS n
            FROM public.crm_duplicate_candidates(p_pipeline, NULL) x) p
    JOIN public.crm_records ca ON ca.id = p.a_id
    JOIN public.crm_records cb ON cb.id = p.b_id;
  RETURN jsonb_build_object('pipeline', p_pipeline, 'pairs', v_rows, 'total', v_total, 'truncated', v_total > 200);
END;
$function$;

-- ───────────────────────────── a brand's host card ─────────────────────────────
-- #4847 M27: a brand linked to a host card as an extra brand finds that card too (main links first).
CREATE OR REPLACE FUNCTION public.ops_brand_host_record(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v record; r public.crm_records;
BEGIN
  -- Hosts and Creators access only (crm_ctx refuses everyone else, 42501).
  SELECT * INTO v FROM public.crm_ctx();
  IF p_brand_id IS NULL THEN RETURN jsonb_build_object('record_id', NULL); END IF;
  SELECT c.* INTO r FROM public.crm_records c
   WHERE c.deleted_at IS NULL AND c.pipeline = 'hosts'
     AND (c.brand_id = p_brand_id
          OR EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand'
                        AND l.brand_id = p_brand_id AND l.removed_at IS NULL))
   ORDER BY (c.brand_id = p_brand_id) DESC, c.created_at, c.id LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('record_id', NULL); END IF;
  RETURN jsonb_build_object('record_id', r.id, 'name', r.name, 'stage', r.stage,
    'owners', COALESCE((SELECT jsonb_agg(public.ops_name(o.owner_email) ORDER BY o.added_at, o.owner_email)
                          FROM public.crm_record_owners o WHERE o.record_id = r.id), '[]'::jsonb),
    'other_record_ids', COALESCE((SELECT jsonb_agg(c.id ORDER BY c.created_at, c.id) FROM public.crm_records c
                                   WHERE c.deleted_at IS NULL AND c.pipeline = 'hosts' AND c.id <> r.id
                                     AND (c.brand_id = p_brand_id
                                          OR EXISTS (SELECT 1 FROM public.crm_record_links l WHERE l.record_id = c.id AND l.kind = 'brand'
                                                        AND l.brand_id = p_brand_id AND l.removed_at IS NULL))), '[]'::jsonb));
END;
$function$;

-- ───────────────────────────── the functions that change (M26's state, edited) ─────────────────────────────

-- #4847 M27: ops_brand_match (see the header).
CREATE OR REPLACE FUNCTION public.ops_brand_match(p_brand_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  b record; v_idents jsonb := '[]'::jsonb; v_hits jsonb; v_rec public.crm_records; v_kind text;
  v_names text; v_exact uuid[]; v_contact text; v_how text; v_brand jsonb;
  v_country text; v_rows jsonb; v_match text; v_near_phone boolean; v_near_handle boolean; v_near_words text;
  v_decided public.ops_work_cards; v_new uuid[]; v_reask boolean := false; v_new_names text;
  v_same_digits boolean; v_different boolean; v_unsure boolean; v_name_key text; v_two_countries text;
  v_same_bad text; v_ends_bad text;
BEGIN
  SELECT br.id, br.name, br.contact_email, br.contact_phone, br.account_id, br.social_links INTO b
    FROM public.brands br WHERE br.id = p_brand_id AND br.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'gone', 'brand', jsonb_build_object('id', p_brand_id)); END IF;
  v_brand := jsonb_build_object('id', b.id, 'name', b.name);
  -- #4847 M27: a brand linked to a host card as an extra brand has a card too.
  IF EXISTS (SELECT 1 FROM public.crm_records h WHERE h.brand_id = b.id AND h.pipeline = 'hosts' AND h.deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.crm_record_links l JOIN public.crm_records h ON h.id = l.record_id
                 WHERE l.kind = 'brand' AND l.brand_id = b.id AND l.removed_at IS NULL
                   AND h.pipeline = 'hosts' AND h.deleted_at IS NULL) THEN
    RETURN jsonb_build_object('status', 'has_card', 'brand', v_brand);
  END IF;
  v_country := public.ops_brand_country(b.id);
  -- The brand's contact email, contact phone, its account's sign-in email
  -- and the handles on its social links, each handle with its platform.
  v_idents := public.ops_brand_idents(b.id);
  v_hits := CASE WHEN jsonb_array_length(v_idents) > 0 THEN public.crm_identifier_matches('hosts', v_idents, NULL) ELSE '[]'::jsonb END;
  -- Only an exact match links by itself (ops_brand_exact_rows): the same
  -- email in its normal form, the same handle on the same platform, or the
  -- same full international phone number. Anything looser is a candidate for
  -- a person to pick.
  v_rows := public.ops_brand_exact_rows(v_idents, v_country);
  v_exact := ARRAY(SELECT DISTINCT (e->>'id')::uuid FROM jsonb_array_elements(v_rows) e ORDER BY 1);

  -- #3980 W3 rework 3: a person's close of this brand's pick or reopen card
  -- is remembered (an agent's or Mingla's close is not a decision), until a
  -- host card that matches exactly appears that was not on that card when
  -- the person decided. Then a person is asked again on that same card;
  -- nothing links by itself.
  -- #3980 W4 rework 2: "a host card that matches exactly and is not on
  -- that card" is ops_brand_new_exact, the very function the cron asks.
  v_decided := public.ops_brand_decided(b.id);
  IF v_decided.id IS NOT NULL THEN
    v_new := public.ops_brand_new_exact(b.id, v_decided.id);
    IF cardinality(v_new) = 0 THEN
      RETURN jsonb_build_object('status', 'decided', 'brand', v_brand, 'card_id', v_decided.id,
        'closed_by', v_decided.closed_by, 'closed_at', v_decided.closed_at, 'close_kind', v_decided.close_kind);
    END IF;
    v_reask := true;
  END IF;

  -- It links only when that one card is the only candidate at all.
  IF NOT v_reask AND cardinality(v_exact) = 1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_hits) h
                                                               WHERE (h->'record'->>'id')::uuid <> v_exact[1]) THEN
    SELECT * INTO v_rec FROM public.crm_records c
     WHERE c.id = v_exact[1] AND c.deleted_at IS NULL AND c.pipeline = 'hosts';
    -- The words name the field that matched: email, then phone, then the
    -- handle with its platform.
    SELECT CASE WHEN bool_or(e->>'kind' = 'email') THEN 'email' WHEN bool_or(e->>'kind' = 'phone') THEN 'phone' ELSE 'handle' END,
           CASE WHEN bool_or(e->>'kind' = 'email') THEN 'email' WHEN bool_or(e->>'kind' = 'phone') THEN 'phone'
                ELSE COALESCE(min(CASE e->>'platform' WHEN 'instagram' THEN 'Instagram' WHEN 'tiktok' THEN 'TikTok' WHEN 'x' THEN 'X'
                                    WHEN 'facebook' THEN 'Facebook' WHEN 'youtube' THEN 'YouTube' WHEN 'linkedin' THEN 'LinkedIn' END) || ' handle', 'handle') END
      INTO v_match, v_kind
      FROM jsonb_array_elements(v_rows) e WHERE (e->>'id')::uuid = v_exact[1];
    -- A Lost card is never reopened silently: a person decides.
    IF v_rec.id IS NOT NULL AND v_rec.stage = 'lost' THEN
      RETURN jsonb_build_object('status', 'reopen', 'brand', v_brand, 'matched', v_kind, 'match_kind', v_match,
        'record', jsonb_build_object('id', v_rec.id, 'name', v_rec.name, 'stage', v_rec.stage));
    END IF;
    -- #4847 M27: a card that already has a brand gets this one as another brand (extra true).
    IF v_rec.id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'link', 'brand', v_brand, 'matched', v_kind, 'match_kind', v_match,
        'extra', v_rec.brand_id IS NOT NULL,
        'record', jsonb_build_object('id', v_rec.id, 'name', v_rec.name, 'stage', v_rec.stage));
    END IF;
  END IF;

  -- #3980 W4 rework: a host card's name holds at most 160 characters, so the
  -- new card takes the brand's first 160, and the same-name check reads
  -- exactly that name.
  v_name_key := public.crm_name_key(btrim(left(btrim(b.name), 160)));
  IF jsonb_array_length(v_hits) = 0 AND cardinality(v_exact) = 0
     AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.pipeline = 'hosts' AND c.deleted_at IS NULL
                        AND c.name_key = v_name_key) THEN
    -- The new card keeps the brand's email or phone as its contact. #4847: it
    -- starts in New lead (a linked brand alone is not proof for Setting up),
    -- or Live when the brand already has a public listing.
    v_contact := COALESCE(NULLIF(btrim(COALESCE(b.contact_email, '')), ''), NULLIF(btrim(COALESCE(b.contact_phone, '')), ''),
                          (SELECT NULLIF(btrim(u.email::text), '') FROM auth.users u WHERE u.id = b.account_id));
    RETURN jsonb_build_object('status', 'create', 'brand', v_brand, 'card_name', btrim(left(btrim(b.name), 160)), 'contact', left(v_contact, 200),
      'stage', CASE WHEN public.crm_brand_is_live(b.id) THEN 'live' ELSE 'prospect' END);  -- #4847: was onboarded
  END IF;

  -- Two or more matches, only near matches, the one match already linked to
  -- another brand, or a card of that name: a person picks from every
  -- candidate.
  SELECT string_agg(h->'record'->>'name', ', ' ORDER BY h->'record'->>'name') INTO v_names
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h;
  v_how := CASE WHEN v_names IS NULL AND NOT v_reask THEN 'name' WHEN cardinality(v_exact) = 0 THEN 'near' ELSE 'exact' END;
  SELECT COALESCE(bool_or(m->>'kind' = 'phone'), false), COALESCE(bool_or(m->>'kind' = 'handle'), false)
    INTO v_near_phone, v_near_handle
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h->'matched_on') = 'array' THEN h->'matched_on' ELSE '[]'::jsonb END) m;
  -- #3980 W3 rework 3: the words say plainly why a person must pick. Each
  -- near phone is one of: the very same digits with no country on record to
  -- read them in; a number that ends the same that cannot be read as a full
  -- number (no country on record for one side); or a number that ends the
  -- same and is a different full number. Never "not the same number" when
  -- the digits are the same.
  -- #3980 W4 rework (W3 retest P3): the very same digits read in two
  -- countries on record are two different numbers, and the words name both
  -- countries; "no country is on record" only when one is missing.
  -- #3980 W4 rework 2: a side whose country is on record but whose digits
  -- do not read as a phone number there is said plainly ("they do not read
  -- as a phone number in United States"), never "no country is on record".
  -- ka/kb: that side's country is known (written with its country code and
  -- readable, or a country on record); na/nb: the country it is read in.
  SELECT COALESCE(bool_or(f.same AND NOT (f.ka AND f.kb)), false),
         COALESCE(bool_or(NOT f.same AND f.fa IS NOT NULL AND f.fb IS NOT NULL), false),
         COALESCE(bool_or(NOT f.same AND NOT (f.ka AND f.kb)), false),
         min(CASE WHEN f.same AND f.fa IS NOT NULL AND f.fb IS NOT NULL
                  THEN public.ops_country_words(f.na) || ' and ' || public.ops_country_words(f.nb) END),
         min(CASE WHEN f.same AND f.ka AND f.kb AND (f.fa IS NULL OR f.fb IS NULL) THEN f.bad END),
         min(CASE WHEN NOT f.same AND f.ka AND f.kb AND (f.fa IS NULL OR f.fb IS NULL) THEN f.bad END)
    INTO v_same_digits, v_different, v_unsure, v_two_countries, v_same_bad, v_ends_bad
    FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
    JOIN public.crm_record_identifiers i ON i.record_id = (h->'record'->>'id')::uuid AND i.kind = 'phone'
    JOIN jsonb_array_elements(v_idents) w ON w->>'kind' = 'phone'
         AND right(public.crm_phone_national(i.value_key), 6) = right(public.crm_phone_national(w->>'value_key'), 6)
    CROSS JOIN LATERAL (SELECT public.ops_record_country(i.record_id) AS na, v_country AS nb) c
    CROSS JOIN LATERAL (SELECT
      public.ops_phone_full(i.value_key, CASE WHEN i.value_key ~ '^[+]' THEN NULL
                                              ELSE public.ops_country_calling_code(c.na) END) AS fa,
      public.ops_phone_full(w->>'value_key', CASE WHEN w->>'value_key' ~ '^[+]' THEN NULL
                                                  ELSE public.ops_country_calling_code(c.nb) END) AS fb) p
    CROSS JOIN LATERAL (SELECT i.value_key = w->>'value_key' AS same, p.fa, p.fb, c.na, c.nb,
      (p.fa IS NOT NULL OR (i.value_key !~ '^[+]' AND c.na IS NOT NULL)) AS ka,
      (p.fb IS NOT NULL OR (w->>'value_key' !~ '^[+]' AND c.nb IS NOT NULL)) AS kb,
      CASE WHEN p.fa IS NULL AND p.fb IS NULL AND c.na IS DISTINCT FROM c.nb
           THEN public.ops_country_words(c.na) || ' or ' || public.ops_country_words(c.nb)
           WHEN p.fa IS NULL THEN public.ops_country_words(c.na) ELSE public.ops_country_words(c.nb) END AS bad) f
   WHERE NOT COALESCE(p.fa = p.fb, false);
  v_near_words := concat_ws(' or ',
    CASE WHEN v_two_countries IS NOT NULL THEN format('the same digits but different numbers in %s', v_two_countries) END,
    CASE WHEN v_same_bad IS NOT NULL THEN format('the same digits, but they do not read as a phone number in %s', v_same_bad) END,
    CASE WHEN v_same_digits THEN 'the same phone number written without a country code, and no country is on record to tell whose number it is' END,
    CASE WHEN v_unsure OR ((v_near_phone OR NOT v_near_handle) AND NOT v_same_digits AND NOT v_different AND v_two_countries IS NULL
                           AND v_same_bad IS NULL AND v_ends_bad IS NULL)
         THEN 'a phone number that ends the same, and no country is on record to tell if it is the same number' END,
    CASE WHEN v_ends_bad IS NOT NULL THEN format('a phone number that ends the same but does not read as a phone number in %s', v_ends_bad) END,
    CASE WHEN v_different THEN 'a phone number that ends the same but is a different full number' END,
    CASE WHEN v_near_handle THEN 'the same handle on another platform' END);
  IF v_reask THEN
    SELECT string_agg(c.name, ', ' ORDER BY c.name) INTO v_new_names FROM public.crm_records c WHERE c.id = ANY (v_new);
  END IF;
  RETURN jsonb_build_object('status', 'pick', 'brand', v_brand, 'how', v_how, 'names', v_names, 'near_words', v_near_words,
    'reask', v_reask, 'card_id', CASE WHEN v_reask THEN v_decided.id END, 'auto_key', CASE WHEN v_reask THEN v_decided.auto_key END,
    'new_names', v_new_names,
    'candidates', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.id)
                              FROM (SELECT DISTINCT (h->'record'->>'id')::uuid AS id, h->'record'->>'name' AS name
                                      FROM jsonb_array_elements(COALESCE(v_hits, '[]'::jsonb)) h
                                    UNION
                                    SELECT c.id, c.name FROM public.crm_records c WHERE c.id = ANY (COALESCE(v_new, ARRAY[]::uuid[]))) x), '[]'::jsonb));
END;
$function$;

-- #4847 M27: ops_brand_autolink_one (see the header).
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
      jsonb_strip_nulls(jsonb_build_object('name', m->>'card_name', 'brand_id', p_brand_id, 'source', 'inbound', 'owners', '[]'::jsonb,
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

-- #4847 M27: crm_reconcile_live (see the header).
CREATE OR REPLACE FUNCTION public.crm_reconcile_live(p_record_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c            record;
  r            public.crm_records;
  v_n          integer := 0;
  v_failed     integer := 0;
  v_failed_ids uuid[] := ARRAY[]::uuid[];
  v_fp         text;
  v_now        timestamptz;
  v_act        uuid;
BEGIN
  -- #4847 M27: a host whose main brand has no public listing, but another linked brand has one, gets that
  -- brand as its main brand, so the loop below moves it to Live exactly as before.
  PERFORM public.crm_links_promote_live(p_record_id);
  FOR c IN
    SELECT x.id, x.brand_id
    FROM public.crm_records x
    WHERE x.pipeline = 'hosts'
      AND x.deleted_at IS NULL
      AND x.archived_at IS NULL  -- #4571 final
      AND x.brand_id IS NOT NULL
      AND x.stage NOT IN ('live', 'lost', 'first_sale', 'selling')  -- #4847
      AND (p_record_id IS NULL OR x.id = p_record_id)
    ORDER BY x.id
  LOOP
    BEGIN
      IF public.crm_brand_is_live(c.brand_id) THEN
        -- Lock the one host, then look again: it may have moved, been
        -- unlinked or been deleted since the list above was read.
        SELECT * INTO r FROM public.crm_records k WHERE k.id = c.id FOR UPDATE;
        IF FOUND AND r.deleted_at IS NULL AND r.archived_at IS NULL AND r.stage NOT IN ('live', 'lost', 'first_sale', 'selling')  -- #4847
           AND public.crm_brand_is_live(r.brand_id) THEN
          v_now := clock_timestamp();
          UPDATE public.crm_records
             SET stage = 'live', went_live_at = COALESCE(went_live_at, v_now),
                 updated_by = 'system', updated_at = v_now
           WHERE id = r.id;
          INSERT INTO public.crm_activity (record_id, kind, actor_email, via, body, from_stage, to_stage, occurred_at, created_at)
          VALUES (r.id, 'stage_move', NULL, 'system',
                  'First listing went live. Stage moved to Live automatically.', r.stage, 'live', v_now, v_now)
          RETURNING id INTO v_act;
          PERFORM public.crm_audit('system', 'crm.stage_auto_live', 'crm_record', r.id::text,
            jsonb_build_object('from', r.stage, 'to', 'live', 'brand_id', r.brand_id, 'activity_id', v_act));
          v_n := v_n + 1;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      -- Everything this host's block did is undone; the others are untouched.
      v_failed := v_failed + 1;
      v_failed_ids := v_failed_ids || c.id;
      RAISE WARNING 'crm_reconcile_live: host % was skipped and will be tried again on the next run (% %)',
        c.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;

  IF v_failed > 0 THEN
    v_fp := md5(array_to_string(ARRAY(SELECT f.id FROM unnest(v_failed_ids) AS f(id) ORDER BY 1), ','));
    IF p_record_id IS NOT NULL THEN
      PERFORM public.crm_audit('system', 'crm.reconcile_failed', 'crm_pipeline', 'hosts',
        jsonb_build_object('failed', v_failed, 'promoted', v_n, 'scope', 'record', 'fingerprint', v_fp));
    ELSIF NOT EXISTS (
            SELECT 1 FROM public.admin_audit_log l
             WHERE l.action = 'crm.reconcile_failed'
               AND l.metadata->>'scope' = 'scheduled'
               AND l.metadata->>'fingerprint' = v_fp
               AND l.created_at > clock_timestamp() - interval '24 hours') THEN
      PERFORM public.crm_audit('system', 'crm.reconcile_failed', 'crm_pipeline', 'hosts',
        jsonb_build_object('failed', v_failed, 'promoted', v_n, 'scope', 'scheduled', 'fingerprint', v_fp));
    END IF;
  END IF;

  IF p_record_id IS NULL THEN
    DELETE FROM public.crm_request_keys k WHERE k.created_at < clock_timestamp() - interval '30 days';
  END IF;
  RETURN v_n;
END;
$function$;

-- #4847 M27: crm_record_get (see the header).
CREATE OR REPLACE FUNCTION public.crm_record_get(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v     record;
  v_rec public.crm_records;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO v_rec FROM public.crm_records c WHERE c.id = p_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: That record is no longer here. It may have been deleted.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object(
    'record', public.crm_record_json(v_rec),
    -- #4847 M27: every brand and place on the card (the main one first), and its open possible duplicates.
    'links', public.crm_links_json(v_rec.id),
    'duplicates', public.crm_record_duplicates_json(v_rec),
    'activity', COALESCE((
      SELECT jsonb_agg(public.crm_activity_json(a) ORDER BY a.occurred_at DESC, a.created_at DESC, a.id)
      FROM (SELECT x.* FROM public.crm_activity x
             WHERE x.record_id = v_rec.id
             ORDER BY x.occurred_at DESC, x.created_at DESC, x.id
             LIMIT 200) a), '[]'::jsonb),
    'imports', public.crm_record_sources_json(v_rec.id),
    'undoable_activity_id', public.crm_undoable_activity(v_rec.id, v.actor_email),
    'files', public.ops_record_files_json(v_rec.id))  -- #4571 W3
    -- #4571 W4: the card's linked demos and, for a host, its scheduler token
    -- (Admin builds usemingla.com/schedule?for=<token> from it). The connector
    -- never passes the token on.
    || CASE WHEN v_rec.pipeline = 'hosts'
            THEN jsonb_build_object('demos', public.crm_record_demos_json(v_rec.id), 'schedule_token', v_rec.schedule_token)
            ELSE '{}'::jsonb END;
END;
$function$;

-- #4847 M27: crm_record_merge (see the header).
CREATE OR REPLACE FUNCTION public.crm_record_merge(p_keep uuid, p_drop uuid, p_request_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v record;
  v_actor text;
  v_now timestamptz := clock_timestamp();
  v_keep public.crm_records; v_drop public.crm_records; v_prev public.crm_record_merges;
  v_link_kind text; v_ids uuid[]; v_emails text[]; v_keys jsonb; v_links jsonb := '[]'::jsonb;
  v_dup_links jsonb := '[]'::jsonb; v_anchor uuid[]; v_moved jsonb; v_result jsonb;
  v_stage_note text; v_stage_to text; v_move jsonb; l record; n public.ops_work_cards; v_merge uuid;
  v_room integer;
  v_brand uuid; v_brand_name text; v_final text;
  v_place uuid; v_prev_manual text; lk public.crm_record_links; v_kl uuid; v_added boolean; v_rl jsonb := '[]'::jsonb; v_extra integer := 0;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_actor := public.crm_4571_person_ctx();
  IF p_request_key IS NULL OR p_request_key !~ '^[A-Za-z0-9_-]{8,70}$' THEN
    RAISE EXCEPTION 'request_key_required: Send a request_key (8 to 70 letters, digits, - or _).' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_prev FROM public.crm_record_merges m WHERE m.merged_by = v_actor AND m.request_key = p_request_key;
  IF FOUND THEN
    IF v_prev.keep_id = p_keep AND v_prev.drop_id = p_drop THEN
      RETURN v_prev.result || jsonb_build_object('replayed', true);
    END IF;
    RAISE EXCEPTION 'request_key_reused: That request_key was used for another merge. Send a new one.' USING ERRCODE = '22023';
  END IF;
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN
    RAISE EXCEPTION 'invalid_merge: Pick two different cards: the one to keep and the duplicate.' USING ERRCODE = '22023';
  END IF;
  -- Both rows, locked in id order so two merges never wait on each other.
  PERFORM 1 FROM public.crm_records c WHERE c.id IN (p_keep, p_drop) ORDER BY c.id FOR UPDATE;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = p_keep AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: The card to keep is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_drop FROM public.crm_records c WHERE c.id = p_drop AND c.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: The duplicate card is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF v_keep.pipeline <> v_drop.pipeline THEN
    RAISE EXCEPTION 'invalid_merge: Both cards must be in the same pipeline (hosts or creators).' USING ERRCODE = '22023';
  END IF;
  IF v_keep.archived_at IS NOT NULL OR v_drop.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'archived_card: Unarchive the card first; only cards on the board are merged.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.ops_claim_assert('crm_record', v_keep.id, v_actor, NULL);
  PERFORM public.ops_claim_assert('crm_record', v_drop.id, v_actor, NULL);
  -- #4847 M27: a card holds many brands, so two cards linked to different Mingla brands may be one host
  -- with two brands. The merge goes ahead; the duplicate's brands become extra brands on the kept card.
  v_link_kind := CASE v_keep.pipeline WHEN 'hosts' THEN 'host' ELSE 'creator' END;

  -- Touches and notes (never created or stage_move rows).
  WITH m AS (UPDATE public.crm_activity a SET record_id = v_keep.id
              WHERE a.record_id = v_drop.id AND a.kind IN ('touch', 'note') RETURNING a.id)
  SELECT COALESCE(array_agg(m.id), ARRAY[]::uuid[]) INTO v_ids FROM m;
  v_moved := jsonb_build_object('activity', to_jsonb(v_ids));

  -- Identifiers the kept card does not have.
  WITH m AS (UPDATE public.crm_record_identifiers i SET record_id = v_keep.id
              WHERE i.record_id = v_drop.id
                AND NOT EXISTS (SELECT 1 FROM public.crm_record_identifiers k
                                 WHERE k.record_id = v_keep.id AND k.kind = i.kind AND k.value_key = i.value_key)
             RETURNING i.id)
  SELECT COALESCE(array_agg(m.id), ARRAY[]::uuid[]) INTO v_ids FROM m;
  v_moved := v_moved || jsonb_build_object('identifiers', to_jsonb(v_ids));

  -- Owners (at most 10 on the kept card), never someone who watches it.
  v_room := GREATEST(0, 10 - (SELECT count(*) FROM public.crm_record_owners o WHERE o.record_id = v_keep.id))::integer;
  WITH pick AS (
    SELECT o.owner_email FROM public.crm_record_owners o
     WHERE o.record_id = v_drop.id
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners k WHERE k.record_id = v_keep.id AND k.owner_email = o.owner_email)
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_watchers w WHERE w.record_id = v_keep.id AND w.watcher_email = o.owner_email)
     ORDER BY o.added_at, o.owner_email LIMIT v_room),
  m AS (UPDATE public.crm_record_owners o SET record_id = v_keep.id
          FROM pick WHERE o.record_id = v_drop.id AND o.owner_email = pick.owner_email RETURNING o.owner_email)
  SELECT COALESCE(array_agg(m.owner_email), ARRAY[]::text[]) INTO v_emails FROM m;
  v_moved := v_moved || jsonb_build_object('owners', to_jsonb(v_emails));

  -- Watchers (at most 10), never someone who owns it.
  v_room := GREATEST(0, 10 - (SELECT count(*) FROM public.crm_record_watchers w WHERE w.record_id = v_keep.id))::integer;
  WITH pick AS (
    SELECT w.watcher_email FROM public.crm_record_watchers w
     WHERE w.record_id = v_drop.id
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_watchers k WHERE k.record_id = v_keep.id AND k.watcher_email = w.watcher_email)
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners o WHERE o.record_id = v_keep.id AND o.owner_email = w.watcher_email)
     ORDER BY w.added_at, w.watcher_email LIMIT v_room),
  m AS (UPDATE public.crm_record_watchers w SET record_id = v_keep.id
          FROM pick WHERE w.record_id = v_drop.id AND w.watcher_email = pick.watcher_email RETURNING w.watcher_email)
  SELECT COALESCE(array_agg(m.watcher_email), ARRAY[]::text[]) INTO v_emails FROM m;
  v_moved := v_moved || jsonb_build_object('watchers', to_jsonb(v_emails));

  -- Demos, imports and files.
  WITH m AS (UPDATE public.crm_record_demos d SET record_id = v_keep.id WHERE d.record_id = v_drop.id RETURNING d.booking_id)
  SELECT COALESCE(array_agg(m.booking_id), ARRAY[]::uuid[]) INTO v_ids FROM m;
  v_moved := v_moved || jsonb_build_object('demos', to_jsonb(v_ids));
  -- #4571 rework: the duplicate's logged emails (W6b crm_email_log), unless
  -- the kept card already has that message (one row per message per card).
  WITH m AS (UPDATE public.crm_email_log e SET record_id = v_keep.id
              WHERE e.record_id = v_drop.id
                AND NOT EXISTS (SELECT 1 FROM public.crm_email_log k WHERE k.record_id = v_keep.id AND k.message_id = e.message_id)
             RETURNING e.id)
  SELECT COALESCE(array_agg(m.id), ARRAY[]::uuid[]) INTO v_ids FROM m;
  v_moved := v_moved || jsonb_build_object('emails', to_jsonb(v_ids));
  WITH m AS (UPDATE public.crm_record_sources s SET record_id = v_keep.id WHERE s.record_id = v_drop.id
             RETURNING s.source_system, s.source_id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('system', m.source_system, 'id', m.source_id)), '[]'::jsonb) INTO v_keys FROM m;
  v_moved := v_moved || jsonb_build_object('sources', v_keys);
  WITH m AS (UPDATE public.ops_work_files f SET record_id = v_keep.id WHERE f.record_id = v_drop.id RETURNING f.id)
  SELECT COALESCE(array_agg(m.id), ARRAY[]::uuid[]) INTO v_ids FROM m;
  v_moved := v_moved || jsonb_build_object('files', to_jsonb(v_ids));

  -- Work links, each with a card event on its card.
  FOR l IN SELECT w.* FROM public.ops_work_links w WHERE w.kind = v_link_kind AND w.target_id = v_drop.id ORDER BY w.card_id LOOP
    IF EXISTS (SELECT 1 FROM public.ops_work_links k WHERE k.card_id = l.card_id AND k.kind = l.kind AND k.target_id = v_keep.id) THEN
      DELETE FROM public.ops_work_links w WHERE w.card_id = l.card_id AND w.kind = l.kind AND w.target_id = v_drop.id;
      v_dup_links := v_dup_links || jsonb_build_array(to_jsonb(l));
    ELSE
      UPDATE public.ops_work_links w SET target_id = v_keep.id, label = left(v_keep.name, 160)
       WHERE w.card_id = l.card_id AND w.kind = l.kind AND w.target_id = v_drop.id;
      v_links := v_links || jsonb_build_array(jsonb_build_object('card_id', l.card_id, 'label', l.label));
    END IF;
    UPDATE public.ops_work_cards c SET revision = revision + 1, updated_by = v_actor, updated_via = NULL, updated_at = v_now
     WHERE c.id = l.card_id RETURNING * INTO n;
    PERFORM public.ops_card_event(l.card_id, v_actor, NULL, 'links',
      format('Merged %s into %s; this card now links %s', v_drop.name, v_keep.name, v_keep.name),
      jsonb_build_object('kind', l.kind, 'id', v_drop.id), jsonb_build_object('kind', l.kind, 'id', v_keep.id),
      n.revision - 1, n.revision);
  END LOOP;
  WITH m AS (UPDATE public.ops_work_cards c SET anchor_id = v_keep.id
              WHERE c.anchor_kind = v_link_kind AND c.anchor_id = v_drop.id RETURNING c.id)
  SELECT COALESCE(array_agg(m.id), ARRAY[]::uuid[]) INTO v_anchor FROM m;
  v_moved := v_moved || jsonb_build_object('links', v_links, 'removed_links', v_dup_links, 'anchors', to_jsonb(v_anchor),
                                           'keep_stage_before', v_keep.stage);

  -- #4847 M27: every brand and place linked to the duplicate moves to the kept card (source merge), unless
  -- the kept card has it already. The duplicate's rows are kept, marked removed, so the undo restores them.
  v_prev_manual := current_setting('mingla.crm_links_manual', true);
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  FOR lk IN SELECT x.* FROM public.crm_record_links x WHERE x.record_id = v_drop.id AND x.removed_at IS NULL
             ORDER BY x.kind, x.is_main DESC, x.linked_at, x.id LOOP
    UPDATE public.crm_record_links SET removed_at = v_now, removed_by = v_actor, is_main = false,
           removed_reason = left('Merged into ' || v_keep.name, 300)
     WHERE id = lk.id;
    SELECT x.id INTO v_kl FROM public.crm_record_links x
     WHERE x.record_id = v_keep.id AND x.kind = lk.kind AND x.removed_at IS NULL
       AND COALESCE(x.brand_id, x.place_id) = COALESCE(lk.brand_id, lk.place_id);
    v_added := v_kl IS NULL;
    IF v_added THEN
      INSERT INTO public.crm_record_links (record_id, kind, brand_id, place_id, is_main, source, linked_by, linked_at)
      VALUES (v_keep.id, lk.kind, lk.brand_id, lk.place_id, false, 'merge', v_actor, v_now) RETURNING id INTO v_kl;
      v_extra := v_extra + 1;
    END IF;
    v_rl := v_rl || jsonb_build_array(jsonb_build_object('drop_link', lk.id, 'was_main', lk.is_main, 'keep_link', v_kl, 'added', v_added));
  END LOOP;
  -- #4571 final (P2-2): the duplicate's Mingla brand moves to a kept card that
  -- has none, as its main brand. The undo gives it back.
  IF v_drop.brand_id IS NOT NULL AND v_keep.brand_id IS NULL THEN
    v_brand := v_drop.brand_id;
    SELECT b.name INTO v_brand_name FROM public.brands b WHERE b.id = v_brand;
    UPDATE public.crm_records SET brand_id = NULL, updated_at = v_now WHERE id = v_drop.id;
    UPDATE public.crm_records SET brand_id = v_brand, updated_at = v_now WHERE id = v_keep.id;
    UPDATE public.crm_record_links SET is_main = true
     WHERE record_id = v_keep.id AND kind = 'brand' AND brand_id = v_brand AND removed_at IS NULL;
    v_keep.brand_id := v_brand;
  END IF;
  -- #4847 M27: the same for the place.
  IF v_drop.place_id IS NOT NULL AND v_keep.place_id IS NULL THEN
    v_place := v_drop.place_id;
    UPDATE public.crm_records SET place_id = NULL, updated_at = v_now WHERE id = v_drop.id;
    UPDATE public.crm_records SET place_id = v_place, updated_at = v_now WHERE id = v_keep.id;
    UPDATE public.crm_record_links SET is_main = true
     WHERE record_id = v_keep.id AND kind = 'place' AND place_id = v_place AND removed_at IS NULL;
    v_keep.place_id := v_place;
  END IF;
  v_extra := v_extra - CASE WHEN v_brand IS NOT NULL THEN 1 ELSE 0 END - CASE WHEN v_place IS NOT NULL THEN 1 ELSE 0 END;
  -- The archived duplicate keeps no brand or place of its own (its links moved); the undo gives them back.
  IF v_drop.brand_id IS NOT NULL AND v_brand IS NULL THEN
    UPDATE public.crm_records SET brand_id = NULL, updated_at = v_now WHERE id = v_drop.id;
  END IF;
  IF v_drop.place_id IS NOT NULL AND v_place IS NULL THEN
    UPDATE public.crm_records SET place_id = NULL, updated_at = v_now WHERE id = v_drop.id;
  END IF;
  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev_manual, ''), 'off'), true);
  v_moved := v_moved || jsonb_build_object('brand_id', v_brand, 'keep_went_live_before', v_keep.went_live_at,
                                           'place_id', v_place, 'record_links', v_rl,
                                           'drop_brand_id', v_drop.brand_id, 'drop_place_id', v_drop.place_id);

  -- The later stage, only if the move is allowed (W4's rule decides).
  IF v_drop.stage <> v_keep.stage
     AND NOT COALESCE((public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'terminal')::boolean, false)
     AND NOT COALESCE((public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'terminal')::boolean, false)
     AND (public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'pos')::integer
         > (public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'pos')::integer THEN
    IF COALESCE((public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'auto')::boolean, false) THEN
      v_stage_note := format('Kept %s: %s sets itself when the brand has a public listing.',
        public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label', public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'label');
    ELSE
      BEGIN
        v_move := public.crm_record_move_stage(v_keep.id, v_drop.stage, NULL, v_keep.stage);
        v_stage_to := v_drop.stage;
      EXCEPTION WHEN invalid_parameter_value OR insufficient_privilege THEN
        v_stage_note := format('Kept %s: %s', public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label',
                               regexp_replace(SQLERRM, '^[a-z_]+: ', ''));
      END;
    END IF;
  END IF;
  -- #4571 final (P2-2): the brand rule sets the stage, as for any brand link
  -- (Onboarded, or Live when the brand has a public listing).
  IF v_brand IS NOT NULL THEN
    PERFORM public.crm_apply_brand_link(v_keep.id);
    SELECT c.stage INTO v_final FROM public.crm_records c WHERE c.id = v_keep.id;
    IF v_final IS DISTINCT FROM v_keep.stage THEN
      v_stage_to := v_final;
      IF (public.crm_stage_def(v_keep.pipeline, v_final)->>'pos')::integer
           >= (public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'pos')::integer THEN
        v_stage_note := NULL;
      ELSIF COALESCE((public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'auto')::boolean, false) THEN
        v_stage_note := format('Moved to %s: %s sets itself when the brand has a public listing.',
          public.crm_stage_def(v_keep.pipeline, v_final)->>'label', public.crm_stage_def(v_keep.pipeline, v_drop.stage)->>'label');
      END IF;
    END IF;
  END IF;
  v_moved := v_moved || jsonb_build_object('stage_to', v_stage_to,
    'keep_stage_after', (SELECT c.stage FROM public.crm_records c WHERE c.id = v_keep.id));

  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at)
  VALUES (v_keep.id, 'note', v_actor, format('Merged %s into this card.', v_drop.name)
            || CASE WHEN v_brand IS NOT NULL THEN format(' Its Mingla brand%s is now linked here.', COALESCE(' ' || v_brand_name, '')) ELSE '' END
            || CASE WHEN v_place IS NOT NULL THEN ' Its Mingla place is now linked here.' ELSE '' END
            || CASE WHEN v_extra > 0 THEN format(' %s more brand or place %s added here.', v_extra, CASE WHEN v_extra = 1 THEN 'link was' ELSE 'links were' END) ELSE '' END,
          v_now, v_now);
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at)
  VALUES (v_drop.id, 'note', v_actor, format('Merged into %s. Its touches, notes, logged emails, contacts, people, demos, files%s and Work links moved there.', v_keep.name,
            CASE WHEN v_brand IS NOT NULL THEN ', Mingla brand' ELSE '' END), v_now, v_now);
  UPDATE public.crm_records SET archived_at = v_now, archived_by = v_actor,
         archived_reason = left('Merged into ' || v_keep.name, 300), merged_into_id = v_keep.id,
         updated_by = v_actor, updated_at = v_now
   WHERE id = v_drop.id;
  UPDATE public.crm_records SET updated_by = v_actor, updated_at = v_now WHERE id = v_keep.id;

  INSERT INTO public.crm_record_merges (keep_id, drop_id, merged_by, merged_at, request_key, moved, result)
  VALUES (v_keep.id, v_drop.id, v_actor, v_now, p_request_key, v_moved, '{}'::jsonb) RETURNING id INTO v_merge;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = p_keep;
  v_result := jsonb_build_object('merge_id', v_merge, 'record', public.crm_record_json(v_keep),
    'moved', jsonb_build_object(
      'activity', jsonb_array_length(v_moved->'activity'), 'identifiers', jsonb_array_length(v_moved->'identifiers'),
      'owners', jsonb_array_length(v_moved->'owners'), 'watchers', jsonb_array_length(v_moved->'watchers'),
      'demos', jsonb_array_length(v_moved->'demos'), 'emails', jsonb_array_length(v_moved->'emails'), 'sources', jsonb_array_length(v_moved->'sources'),
      'files', jsonb_array_length(v_moved->'files'), 'links', jsonb_array_length(v_moved->'links') + jsonb_array_length(v_moved->'removed_links')),
    'stage_to', v_stage_to, 'stage_note', v_stage_note, 'undo_until', v_now + interval '7 days', 'replayed', false);
  UPDATE public.crm_record_merges SET result = v_result WHERE id = v_merge;
  PERFORM public.crm_audit(v_actor, 'crm.merge', 'crm_record', v_keep.id::text,
    jsonb_build_object('merge_id', v_merge, 'drop_id', v_drop.id, 'moved', v_result->'moved', 'stage_to', v_stage_to));
  RETURN v_result;
END;
$function$;

-- #4847 M27: crm_record_unmerge (see the header).
CREATE OR REPLACE FUNCTION public.crm_record_unmerge(p_merge_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v record; v_actor text; v_now timestamptz := clock_timestamp();
  m public.crm_record_merges; v_keep public.crm_records; v_drop public.crm_records; v_kind text; l jsonb; n public.ops_work_cards;
  v_brand uuid; v_restore boolean := false; v_target text; v_brand_ok boolean;
  v_place uuid; v_prev_manual text; rl jsonb; v_next uuid;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_actor := public.crm_4571_person_ctx();
  SELECT * INTO m FROM public.crm_record_merges x WHERE x.id = p_merge_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That merge is not here.' USING ERRCODE = 'P0002'; END IF;
  IF m.unmerged_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_undone: This merge was already undone.' USING ERRCODE = '22023';
  END IF;
  IF m.merged_at < v_now - interval '7 days' THEN
    RAISE EXCEPTION 'too_late: A merge can be undone for 7 days. Move what you need by hand; the merge log lists every row it moved.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.crm_records c WHERE c.id IN (m.keep_id, m.drop_id) ORDER BY c.id FOR UPDATE;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = m.keep_id;
  SELECT * INTO v_drop FROM public.crm_records c WHERE c.id = m.drop_id;
  IF v_keep.deleted_at IS NOT NULL OR v_drop.deleted_at IS NOT NULL OR v_drop.merged_into_id IS DISTINCT FROM v_keep.id THEN
    RAISE EXCEPTION 'cannot_undo: One of the two cards changed since (deleted, or no longer merged), so the merge cannot be undone.' USING ERRCODE = '22023';
  END IF;
  v_kind := CASE v_keep.pipeline WHEN 'hosts' THEN 'host' ELSE 'creator' END;
  -- #4571 final (P2-2): the Mingla brand the merge moved goes back to the
  -- duplicate. If the kept card's brand changed since, nothing is written.
  v_brand := (m.moved->>'brand_id')::uuid;
  IF v_brand IS NOT NULL AND v_keep.brand_id IS DISTINCT FROM v_brand THEN
    RAISE EXCEPTION '%', format('brand_conflict: The Mingla brand on %s changed since the merge, so the merge cannot be undone. Link %s''s brand back on %s first, or move what you need by hand.',
      v_keep.name, v_drop.name, v_keep.name) USING ERRCODE = '22023';
  END IF;
  -- The kept card goes back to the stage it had before the merge when it is
  -- still where the merge (and its brand) left it.
  v_restore := v_brand IS NOT NULL AND v_keep.stage IS NOT DISTINCT FROM m.moved->>'keep_stage_after'
               AND v_keep.stage IS DISTINCT FROM m.moved->>'keep_stage_before';
  v_target := CASE WHEN v_restore THEN m.moved->>'keep_stage_before' ELSE v_keep.stage END;
  -- The brand that stays on the kept card (#4571 final: one that exists).
  v_brand_ok := v_brand IS NULL AND v_keep.brand_id IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.brands b WHERE b.id = v_keep.brand_id AND b.deleted_at IS NULL);
  -- #4571 rework gate for INVARIANT crm-demo-before-demo-booked (the
  -- crm_demo_unlink rule): the demos go back to the duplicate, so a kept host
  -- in Demo booked, Onboarded or Live that would be left with no booked demo
  -- (and is not grandfathered) is refused. The undo writes nothing then; the
  -- person moves the kept card back first, as for an unlink.
  -- #4571 final: the stage the kept card is left in, and the brand it keeps.
  IF v_keep.pipeline = 'hosts' AND v_target IN ('meeting', 'onboarded', 'live') AND v_keep.demo_rule_exempt_at IS NULL
     -- #4571 W7: a kept host at Onboarded or Live with its brand linked stays valid.
     AND NOT (v_target IN ('onboarded', 'live') AND v_brand_ok)
     AND EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                  WHERE d.record_id = v_keep.id AND k.status IN ('booked', 'moved')
                    AND d.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e))
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_demos d JOIN public.book_call_leads k ON k.id = d.booking_id
                      WHERE d.record_id = v_keep.id AND k.status IN ('booked', 'moved')
                        AND d.booking_id NOT IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e)) THEN
    RAISE EXCEPTION '%', format('demo_in_use: %s is in %s on the demo that came from %s, and undoing the merge sends that demo back. Move %s back to %s first, then undo the merge.',
      v_keep.name, public.crm_stage_def('hosts', v_keep.stage)->>'label', v_drop.name, v_keep.name,
      COALESCE(public.crm_stage_def('hosts', CASE WHEN m.moved->>'keep_stage_before' IN ('meeting', 'onboarded', 'live') THEN 'replied'
                                                ELSE m.moved->>'keep_stage_before' END)->>'label', 'Replied'))
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.crm_activity a SET record_id = v_drop.id
   WHERE a.record_id = v_keep.id AND a.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'activity') e);
  UPDATE public.crm_record_identifiers i SET record_id = v_drop.id
   WHERE i.record_id = v_keep.id AND i.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'identifiers') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_identifiers d WHERE d.record_id = v_drop.id AND d.kind = i.kind AND d.value_key = i.value_key);
  UPDATE public.crm_record_owners o SET record_id = v_drop.id
   WHERE o.record_id = v_keep.id AND o.owner_email IN (SELECT e #>> '{}' FROM jsonb_array_elements(m.moved->'owners') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_owners d WHERE d.record_id = v_drop.id AND d.owner_email = o.owner_email);
  UPDATE public.crm_record_watchers w SET record_id = v_drop.id
   WHERE w.record_id = v_keep.id AND w.watcher_email IN (SELECT e #>> '{}' FROM jsonb_array_elements(m.moved->'watchers') e)
     AND NOT EXISTS (SELECT 1 FROM public.crm_record_watchers d WHERE d.record_id = v_drop.id AND d.watcher_email = w.watcher_email);
  UPDATE public.crm_record_demos d SET record_id = v_drop.id
   WHERE d.record_id = v_keep.id AND d.booking_id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'demos') e);
  UPDATE public.crm_email_log e SET record_id = v_drop.id
   WHERE e.record_id = v_keep.id AND e.id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(m.moved->'emails', '[]'::jsonb)) x)
     AND NOT EXISTS (SELECT 1 FROM public.crm_email_log d WHERE d.record_id = v_drop.id AND d.message_id = e.message_id);
  UPDATE public.crm_record_sources s SET record_id = v_drop.id
   WHERE s.record_id = v_keep.id
     AND (s.source_system, s.source_id) IN (SELECT e->>'system', e->>'id' FROM jsonb_array_elements(m.moved->'sources') e);
  UPDATE public.ops_work_files f SET record_id = v_drop.id
   WHERE f.record_id = v_keep.id AND f.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'files') e);
  FOR l IN SELECT e FROM jsonb_array_elements(m.moved->'links') e LOOP
    UPDATE public.ops_work_links w SET target_id = v_drop.id, label = l->>'label'
     WHERE w.card_id = (l->>'card_id')::uuid AND w.kind = v_kind AND w.target_id = v_keep.id;
    UPDATE public.ops_work_cards c SET revision = revision + 1, updated_by = v_actor, updated_via = NULL, updated_at = v_now
     WHERE c.id = (l->>'card_id')::uuid RETURNING * INTO n;
    IF n.id IS NOT NULL THEN
      PERFORM public.ops_card_event(n.id, v_actor, NULL, 'links', format('Undid the merge: this card links %s again', v_drop.name),
        NULL, jsonb_build_object('kind', v_kind, 'id', v_drop.id), n.revision - 1, n.revision);
    END IF;
  END LOOP;
  INSERT INTO public.ops_work_links (card_id, kind, target_id, label, added_by, added_via, added_at)
  SELECT (e->>'card_id')::uuid, e->>'kind', (e->>'target_id')::uuid, e->>'label', e->>'added_by', e->>'added_via', (e->>'added_at')::timestamptz
    FROM jsonb_array_elements(m.moved->'removed_links') e
   WHERE EXISTS (SELECT 1 FROM public.ops_work_cards c WHERE c.id = (e->>'card_id')::uuid)
  ON CONFLICT DO NOTHING;
  UPDATE public.ops_work_cards c SET anchor_id = v_drop.id
   WHERE c.anchor_kind = v_kind AND c.anchor_id = v_keep.id
     AND c.id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(m.moved->'anchors') e);

  -- #4847 M27: the brand and place links the merge moved go back: the ones it added to the kept card are
  -- taken off, the duplicate's own are restored as they were (main or not).
  v_place := (m.moved->>'place_id')::uuid;
  v_prev_manual := current_setting('mingla.crm_links_manual', true);
  PERFORM set_config('mingla.crm_links_manual', 'on', true);
  FOR rl IN SELECT e FROM jsonb_array_elements(COALESCE(m.moved->'record_links', '[]'::jsonb)) e LOOP
    IF (rl->>'added')::boolean THEN
      DELETE FROM public.crm_record_links x WHERE x.id = (rl->>'keep_link')::uuid AND x.record_id = v_keep.id;
    END IF;
  END LOOP;
  FOR rl IN SELECT e FROM jsonb_array_elements(COALESCE(m.moved->'record_links', '[]'::jsonb)) e
             ORDER BY (e->>'was_main')::boolean LOOP
    UPDATE public.crm_record_links x SET removed_at = NULL, removed_by = NULL, removed_reason = NULL,
           is_main = (rl->>'was_main')::boolean
     WHERE x.id = (rl->>'drop_link')::uuid AND x.record_id = v_drop.id
       AND NOT EXISTS (SELECT 1 FROM public.crm_record_links y
                        WHERE y.record_id = v_drop.id AND y.kind = x.kind AND y.removed_at IS NULL
                          AND COALESCE(y.brand_id, y.place_id) = COALESCE(x.brand_id, x.place_id));
  END LOOP;
  IF v_place IS NOT NULL THEN
    UPDATE public.crm_records SET place_id = NULL, updated_at = v_now WHERE id = v_keep.id AND place_id = v_place;
  END IF;
  IF m.moved ? 'drop_brand_id' THEN
    UPDATE public.crm_records SET brand_id = (m.moved->>'drop_brand_id')::uuid, place_id = (m.moved->>'drop_place_id')::uuid,
           updated_at = v_now
     WHERE id = v_drop.id;
  END IF;

  -- #4571 final (P2-2): the brand back to the duplicate; the kept card back
  -- to its stage (and went_live_at) from before the merge, or, when a person
  -- moved it since, the brand rule decides as for any unlink.
  IF v_brand IS NOT NULL THEN
    UPDATE public.crm_records
       SET brand_id = NULL, stage = v_target,
           went_live_at = CASE WHEN v_restore THEN (m.moved->>'keep_went_live_before')::timestamptz ELSE went_live_at END,
           updated_by = v_actor, updated_at = v_now
     WHERE id = v_keep.id;
    UPDATE public.crm_records SET brand_id = v_brand, updated_at = v_now WHERE id = v_drop.id;
    IF v_restore THEN
      INSERT INTO public.crm_activity (record_id, kind, actor_email, body, from_stage, to_stage, occurred_at, created_at)
      VALUES (v_keep.id, 'stage_move', v_actor,
              format('Undid the merge: the Mingla brand went back to %s. Stage moved back to %s.', v_drop.name,
                     public.crm_stage_def(v_keep.pipeline, v_target)->>'label'),
              v_keep.stage, v_target, v_now, v_now);
    ELSE
      PERFORM public.crm_apply_brand_link(v_keep.id);
    END IF;
  END IF;

  PERFORM set_config('mingla.crm_links_manual', COALESCE(NULLIF(v_prev_manual, ''), 'off'), true);
  -- #4847 M27: a kept card left with no main brand or place, but with others linked by hand since the
  -- merge, gets one of those as its main (the brand rule runs as for any link).
  v_next := public.crm_links_next_main(v_keep.id, 'place');
  IF v_next IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = v_keep.id AND c.place_id IS NOT NULL) THEN
    PERFORM public.crm_links_apply_main(v_keep.id, 'place', v_next, v_actor);
  END IF;
  v_next := public.crm_links_next_main(v_keep.id, 'brand');
  IF v_next IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_records c WHERE c.id = v_keep.id AND c.brand_id IS NOT NULL) THEN
    PERFORM public.crm_links_apply_main(v_keep.id, 'brand', v_next, v_actor);
  END IF;
  UPDATE public.crm_records SET archived_at = NULL, archived_by = NULL, archived_reason = NULL, merged_into_id = NULL,
         updated_by = v_actor, updated_at = v_now WHERE id = v_drop.id;
  INSERT INTO public.crm_activity (record_id, kind, actor_email, body, occurred_at, created_at) VALUES
    (v_keep.id, 'note', v_actor, format('Undid the merge of %s.', v_drop.name), v_now, v_now),
    (v_drop.id, 'note', v_actor, format('Undid the merge into %s. This card is back on the board.', v_keep.name), v_now, v_now);
  UPDATE public.crm_record_merges SET unmerged_at = v_now, unmerged_by = v_actor WHERE id = m.id;
  PERFORM public.crm_audit(v_actor, 'crm.unmerge', 'crm_record', v_keep.id::text,
    jsonb_build_object('merge_id', m.id, 'drop_id', v_drop.id));
  SELECT * INTO v_drop FROM public.crm_records c WHERE c.id = m.drop_id;
  SELECT * INTO v_keep FROM public.crm_records c WHERE c.id = m.keep_id;
  RETURN jsonb_build_object('record', public.crm_record_json(v_drop), 'kept', public.crm_record_json(v_keep),
    'stage_note', CASE WHEN v_restore
      THEN format('%s is back in %s, where it was before the merge, and %s has its Mingla brand again.', v_keep.name,
                  public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label', v_drop.name)
      WHEN m.moved->>'stage_to' IS NOT NULL
      THEN format('%s stays in %s, where the merge moved it. Move it back yourself if that was wrong.', v_keep.name,
                  public.crm_stage_def(v_keep.pipeline, v_keep.stage)->>'label') END);
END;
$function$;


-- #4847 M27: ops_brand_autolink (#4134's body, one change): a brand already on a host card as another brand is not
-- picked again each run, so it never takes one of the run's 25 places from a new brand.
CREATE OR REPLACE FUNCTION public.ops_brand_autolink()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v_since timestamptz; b record; v_res jsonb; v_linked integer := 0; v_created integer := 0; v_pick integer := 0;
        v_busy integer := 0; v_settled boolean; v_status text;
BEGIN
  v_since := public.ops_try_timestamptz(public.ops_setting('brand_auto_since') #>> '{}');
  IF v_since IS NULL THEN RETURN jsonb_build_object('linked', 0, 'created', 0, 'pick', 0); END IF;
  -- #3980 W3 rework 2: a brand whose pick or reopen card a person closed is
  -- decided ("stays Lost" included); a brand the last run could not settle
  -- waits until its next try. #3980 W3 rework 3: only a person's close is a
  -- decision (an agent's close is not). #3980 W4 rework: "decided" is
  -- ops_brand_decided, the same function the owner's preview and confirm
  -- read.
  -- #3980 W4 rework 2: a decided brand is asked again on exactly the test
  -- the preview and the confirm use: ops_brand_new_exact, a host card that
  -- matches exactly and is not on the card the person closed, whenever that
  -- card appeared (before or after the close). To keep each run cheap, a
  -- decided brand is looked at when something could have changed its
  -- answer: never looked at since the person's latest close, a card or
  -- brand change since its last look (a contact point added, a card or the
  -- brand edited), or a day since its last look. At most 25 brands a run,
  -- and a run never waits for a brand an owner's confirm is working on.
  -- #3980 Wave 4 prep: the order puts real changes before routine looks.
  -- Tier 0: brands nobody decided about. Tier 1: a decided brand with a real
  -- change since its last look (or since the close, if never looked at): the
  -- brand edited, or a host card with one of its contact points added or
  -- edited. Tier 2: a decided brand never looked at since the person's latest
  -- close. Tier 3: decided brands due only for their daily look. So a real
  -- change is never held behind many routine looks.
  FOR b IN SELECT c.id, c.decided_id FROM (
           SELECT c0.*,
                  CASE WHEN c0.decided_id IS NULL THEN 0
                       WHEN c0.updated_at > COALESCE(c0.looked_at, c0.closed_at)
                         OR public.ops_brand_changed_since(c0.id, COALESCE(c0.looked_at, c0.closed_at)) THEN 1
                       WHEN c0.looked_at IS NULL OR c0.looked_at < c0.closed_at THEN 2
                       ELSE 3 END AS tier
             FROM (
             SELECT br.id, br.created_at, d.id AS decided_id, d.closed_at,
                    (SELECT t.updated_at FROM public.ops_brand_autolink_waits t
                      WHERE t.brand_id = br.id AND t.last_status = 'decided') AS looked_at,
                    br.updated_at
               FROM public.brands br
               LEFT JOIN LATERAL public.ops_brand_decided(br.id) d ON true
              WHERE br.deleted_at IS NULL AND br.created_at >= v_since
                AND NOT EXISTS (SELECT 1 FROM public.crm_records h WHERE h.brand_id = br.id AND h.pipeline = 'hosts' AND h.deleted_at IS NULL)
                -- #4847 M27: a brand on a host card as another brand (crm_record_links) is carded too.
                AND NOT EXISTS (SELECT 1 FROM public.crm_record_links l JOIN public.crm_records h ON h.id = l.record_id
                                  WHERE l.kind = 'brand' AND l.brand_id = br.id AND l.removed_at IS NULL
                                    AND h.pipeline = 'hosts' AND h.deleted_at IS NULL)
                AND NOT EXISTS (SELECT 1 FROM public.ops_work_cards k WHERE k.auto_key IN ('brand_pick:' || br.id, 'brand_lost:' || br.id)
                                  AND k.archived_at IS NULL AND k.status <> 'done')
                AND NOT EXISTS (SELECT 1 FROM public.ops_brand_autolink_waits t WHERE t.brand_id = br.id AND t.next_at > now())) c0
             OFFSET 0) c
            WHERE c.tier < 3 OR c.looked_at < now() - interval '1 day'
            -- Brands nobody decided about come first, so looks at decided
            -- brands never hold back a new brand; daily-only looks come last.
            ORDER BY c.tier, c.created_at, c.id LIMIT 25 LOOP
    v_settled := false; v_status := NULL;
    BEGIN
      IF b.decided_id IS NOT NULL AND cardinality(public.ops_brand_new_exact(b.id, b.decided_id)) = 0 THEN
        -- Still decided: nothing matches exactly that is not on the card.
        v_status := 'decided';
      -- #3980 W4 rework 2: the run never waits for a brand someone else is
      -- working on (an owner's confirm holds it): it leaves the brand for the
      -- next run, with no wait and nothing counted. So a confirm and a run
      -- can never wait for each other.
      ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('ops_brand_autolink:' || b.id, 0)) THEN
        v_status := 'busy';
      ELSE
        v_res := public.ops_brand_autolink_one(b.id);
        v_status := v_res->>'status';
        CASE v_status WHEN 'linked' THEN v_linked := v_linked + 1; WHEN 'created' THEN v_created := v_created + 1;
                      WHEN 'pick' THEN v_pick := v_pick + 1; WHEN 'ask_reopen' THEN v_pick := v_pick + 1; ELSE NULL; END CASE;
        v_settled := v_status IN ('linked', 'created', 'has_card', 'gone')
                     OR (v_status IN ('pick', 'ask_reopen') AND v_res->'card'->>'status' IN ('added', 'kept', 'reopened') AND v_res->'card'->>'id' IS NOT NULL);
        IF NOT v_settled AND v_status <> 'decided' THEN
          v_status := left(v_status || COALESCE(':' || (v_res->'card'->>'status'), ''), 40);
        END IF;
      END IF;
    EXCEPTION
      -- Two writers met on the same card at the same moment: the brand is
      -- left for the next run, never held back as if it failed.
      WHEN deadlock_detected OR lock_not_available OR serialization_failure OR SQLSTATE 'PT409' THEN
        v_status := 'busy';
      WHEN others THEN
        RAISE WARNING 'ops_brand_autolink: brand % stopped (% %)', b.id, SQLSTATE, SQLERRM;
        v_status := 'stopped';
    END;
    IF v_status = 'busy' THEN
      v_busy := v_busy + 1;
      CONTINUE;
    END IF;
    BEGIN
      IF v_status = 'decided' THEN
        -- #3980 W3 rework 3: still decided. No wait; the time of this look is
        -- kept so the brand is looked at again only when something changed.
        INSERT INTO public.ops_brand_autolink_waits AS t (brand_id, tries, next_at, last_status)
        VALUES (b.id, 1, now(), 'decided')
        ON CONFLICT (brand_id) DO UPDATE SET tries = 1, next_at = now(), last_status = 'decided', updated_at = now();
      ELSIF v_settled THEN
        DELETE FROM public.ops_brand_autolink_waits t WHERE t.brand_id = b.id;
      ELSE
        INSERT INTO public.ops_brand_autolink_waits AS t (brand_id, tries, next_at, last_status)
        VALUES (b.id, 1, now() + interval '1 hour', COALESCE(v_status, 'unsettled'))
        ON CONFLICT (brand_id) DO UPDATE
          SET tries = LEAST(t.tries + 1, 1000),
              next_at = now() + LEAST(interval '1 hour' * power(2, LEAST(t.tries, 10)), interval '7 days'),
              last_status = EXCLUDED.last_status, updated_at = now();
      END IF;
    EXCEPTION WHEN others THEN RAISE WARNING 'ops_brand_autolink: brand % wait not saved (% %)', b.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('linked', v_linked, 'created', v_created, 'pick', v_pick, 'busy', v_busy);
END;
$function$;

COMMIT;
