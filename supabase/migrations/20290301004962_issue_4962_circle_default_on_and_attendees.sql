-- #4962 — A brand's circle reaches people by default, with a clear way to stop.
--
-- Seth's decisions on #4962 (18 Dec 2026) replace #3682's opt-in rule
-- (I-3682-FRIENDS-REACH-OPT-IN):
--   1. Friends of followers is ON for everyone unless they switch it off. This
--      ships dark behind brand_circle_extended_default_on_v1 (seeded OFF here):
--      with the switch on, a person with NO preference row counts; a row with
--      extended_brand_reach_enabled = false always means off; an explicit on
--      always counts. Turning off is always accepted, whatever the platform.
--   2. The links that count: paired people, friends, friends of friends of a
--      follower (or Book person), and people who went to the same paid event as
--      one (unchanged from #1777).
--   3. Everyone who attends the brand's own events is in its circle: ticket
--      buyers, RSVPs (and their named guests), bookings, guest-list entries and
--      comps. Someone with no account yet joins automatically once an account
--      owns the same email or phone, decided only by public.account_owns_contact
--      (#4063, the one ownership rule). An explicit off, a per-brand exit and
--      blocks still win; a follower or Book person stays in their own group.
--      This link ships behind the same switch: with
--      brand_circle_extended_default_on_v1 off, the circle is exactly #1777's.
--   4. Per-recipient checks no longer rebuild the whole friend graph: the
--      resolver drives from the candidate list when one is given, and the push
--      worklist and the combined Blast audience resolve once per send.
--
-- What a brand sees never changes: names and photos only. brand_reach_members
-- keeps reason_code 'extended_circle' (the Host wire contract); the specific
-- reason is read only at send time (public.issue_4962_circle_reasons) so each
-- message can say why it came.
--
-- This migration's invariant declarations live in
-- supabase/migrations/__tests__/issue_4962_circle_default_on.implementor.pg17.test.sql.
--
-- Not touched (owned by #4943 / #4964): issue_1777_after_source_change,
-- issue_1777_refresh_brand_reach_batch and its cron job. This migration adds
-- its own triggers for the new sources and the new switch.

BEGIN;

DO $preflight$
DECLARE v_off bigint; v_on bigint;
BEGIN
  IF to_regprocedure('public.issue_1777_resolve_brand_circle_members(uuid,text,uuid[])') IS NULL
     OR to_regprocedure('public.issue_1777_mark_brand_reach_dirty(uuid[],text)') IS NULL
     OR to_regprocedure('public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])') IS NULL
     OR to_regprocedure('private.issue_3682_circle_invite_person_ids(uuid,text[])') IS NULL
     OR to_regprocedure('public.issue_3682_explorer_friends_reach_v1(text)') IS NULL
     OR to_regprocedure('public.issue_3682_set_friends_reach_v1(text,boolean)') IS NULL
     OR to_regprocedure('public.issue_3682_campaign_push_reason(uuid,uuid,text)') IS NULL
     OR to_regprocedure('public.biz_marketing_push_send_worklist_v1(uuid)') IS NULL
     OR to_regprocedure('public.biz_marketing_combined_send_audience_v1(uuid)') IS NULL
     OR to_regprocedure('public.issue_4273_phone_key(text)') IS NULL
     OR to_regclass('public.verified_phone_identities') IS NULL
     OR to_regclass('public.brand_reach_dirty_queue') IS NULL THEN
    RAISE EXCEPTION 'issue_4962_prerequisite_missing';
  END IF;
  SELECT count(*) FILTER (WHERE NOT extended_brand_reach_enabled),
         count(*) FILTER (WHERE extended_brand_reach_enabled)
    INTO v_off, v_on FROM public.brand_circle_preferences;
  -- Every false row was written by issue_3682_set_friends_reach_v1: a deliberate
  -- "off", which stays off under the new default.
  RAISE NOTICE 'issue_4962 preference rows: off=% on=%', v_off, v_on;
END;
$preflight$;

INSERT INTO public.feature_flags(flag_key, is_enabled, description)
VALUES ('brand_circle_extended_default_on_v1', false,
  '#4962: people with no Friends of followers choice count as on (explicit off always wins)')
ON CONFLICT (flag_key) DO NOTHING;

COMMENT ON COLUMN public.brand_circle_preferences.extended_brand_reach_enabled IS
  '#4962: false = the person switched brand circle reach off (always wins). true = switched on. '
  'No row = follow the brand_circle_extended_default_on_v1 switch.';

-- Brand-scoped attendance reads (both tables had only venue/event indexes).
CREATE INDEX IF NOT EXISTS issue_4962_guest_list_brand_idx
  ON public.venue_guest_list_entries (brand_id) WHERE status = 'on_list';
CREATE INDEX IF NOT EXISTS issue_4962_comp_brand_idx
  ON public.guest_comp_entries (brand_id) WHERE status IN ('active', 'checked_in');

-- ── The preference rule (one owner) ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.issue_4962_extended_default_on()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  SELECT COALESCE((SELECT f.is_enabled FROM public.feature_flags f
                    WHERE f.flag_key = 'brand_circle_extended_default_on_v1'), false)
$fn$;

CREATE OR REPLACE FUNCTION private.issue_4962_reach_allowed(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN pref.user_id IS NULL THEN private.issue_4962_extended_default_on()
    ELSE pref.extended_brand_reach_enabled IS TRUE
      AND pref.extended_brand_reach_decided_at IS NOT NULL
  END
  FROM (SELECT p_user_id AS user_id) one
  LEFT JOIN public.brand_circle_preferences pref ON pref.user_id = one.user_id
$fn$;

-- ── Who may appear at all (the #1777 eligible rule, for a given id list) ────
CREATE OR REPLACE FUNCTION private.issue_4962_eligible(p_ids uuid[])
RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  SELECT x.id, left(x.clean_name, 120), x.avatar_url
  FROM (
    SELECT p.id, p.avatar_url, auth_identity.j,
      p.active, p.explorer_deleted_at, p.has_completed_onboarding, p.visibility_mode,
      regexp_replace(btrim(CASE
        WHEN nullif(btrim(p.first_name),'') IS NOT NULL AND nullif(btrim(p.last_name),'') IS NOT NULL THEN btrim(p.first_name)||' '||btrim(p.last_name)
        WHEN nullif(btrim(p.first_name),'') IS NOT NULL THEN btrim(p.first_name)
        WHEN nullif(btrim(p.display_name),'') IS NOT NULL THEN btrim(p.display_name)
        WHEN nullif(btrim(p.username),'') IS NOT NULL THEN btrim(p.username)
        ELSE '' END),'[[:space:]]+',' ','g') AS clean_name
    FROM (SELECT DISTINCT i.id FROM unnest(COALESCE(p_ids, '{}'::uuid[])) AS i(id) WHERE i.id IS NOT NULL) ids
    JOIN public.profiles p ON p.id = ids.id
    JOIN auth.users au ON au.id = p.id
    CROSS JOIN LATERAL (SELECT to_jsonb(au) AS j) auth_identity
  ) x
  WHERE x.active IS TRUE
    AND (x.j->>'deleted_at') IS NULL
    AND ((x.j->>'banned_until') IS NULL OR (x.j->>'banned_until')::timestamptz <= statement_timestamp())
    AND x.explorer_deleted_at IS NULL
    AND x.has_completed_onboarding IS TRUE
    AND x.visibility_mode IS NOT NULL AND x.visibility_mode <> 'private'
    AND length(x.clean_name) BETWEEN 1 AND 120
    AND x.clean_name !~ '[[:cntrl:]]'
$fn$;

-- ── Everyone who attended this brand's own events ───────────────────────────
-- One row per attendance. user_id is set when the row names an account; for a
-- row without one, (channel, contact) carries the email (lower-cased) or the
-- phone key the row was made with, for matching a verified account.
CREATE OR REPLACE FUNCTION private.issue_4962_brand_attendance(p_brand_id uuid)
RETURNS TABLE(user_id uuid, channel text, contact text, event_id uuid, recency timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  WITH brand_events AS MATERIALIZED (
    SELECT e.id FROM public.events e
     WHERE e.brand_id = p_brand_id AND e.deleted_at IS NULL
       AND e.status IN ('scheduled', 'live', 'ended')
  ), raw AS (
    -- Ticket buyers: a paid or part-refunded order that still holds a live,
    -- approved ticket (or an order that never had tickets).
    SELECT o.buyer_user_id AS account, lower(btrim(o.buyer_email)) AS email,
      public.issue_4273_phone_key(COALESCE(o.buyer_phone_e164, o.buyer_phone)) AS phone,
      o.event_id, COALESCE(o.confirmed_at, o.created_at) AS recency
      FROM public.orders o JOIN brand_events be ON be.id = o.event_id
     WHERE o.payment_status IN ('paid', 'partial_refund')
       AND (EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.event_id = o.event_id
                     AND t.approval_status IN ('auto', 'approved') AND t.status IN ('valid', 'used'))
            OR NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id))
    UNION ALL
    -- Ticket holders (a ticket passed on to someone else).
    SELECT t.holder_user_id, lower(btrim(t.holder_email)), public.issue_4273_phone_key(t.holder_phone_e164),
      t.event_id, t.transfer_claimed_at
      FROM public.tickets t JOIN brand_events be ON be.id = t.event_id
     WHERE t.status IN ('valid', 'used') AND t.approval_status IN ('auto', 'approved')
       AND (t.holder_user_id IS NOT NULL OR t.holder_email IS NOT NULL OR t.holder_phone_e164 IS NOT NULL)
    UNION ALL
    -- RSVPs that are going and approved.
    SELECT r.user_id, lower(btrim(r.guest_email)), public.issue_4273_phone_key(r.guest_phone),
      r.event_id, r.created_at
      FROM public.event_rsvps r JOIN brand_events be ON be.id = r.event_id
     WHERE r.rsvp_status = 'going' AND COALESCE(r.approval_status, 'approved') = 'approved'
    UNION ALL
    -- The named guests on those RSVPs.
    SELECT g.matched_user_id, lower(btrim(g.email)), public.issue_4273_phone_key(g.phone),
      r.event_id, g.created_at
      FROM public.event_rsvp_guests g
      JOIN public.event_rsvps r ON r.id = g.rsvp_id
      JOIN brand_events be ON be.id = r.event_id
     WHERE r.rsvp_status = 'going' AND COALESCE(r.approval_status, 'approved') = 'approved'
    UNION ALL
    -- Bookings that were kept.
    SELECT v.consumer_user_id, lower(btrim(v.guest_email)), public.issue_4273_phone_key(v.guest_phone_e164),
      NULL::uuid, v.reserved_for
      FROM public.reservations v
     WHERE v.brand_id = p_brand_id AND v.status IN ('confirmed', 'seated', 'completed')
    UNION ALL
    -- Guest-list entries (a phone only).
    SELECT NULL::uuid, NULL::text, public.issue_4273_phone_key(l.phone_e164), l.event_id, l.created_at
      FROM public.venue_guest_list_entries l
     WHERE l.brand_id = p_brand_id AND l.status = 'on_list'
    UNION ALL
    -- Comps (an email only; a comp with an order is also a paid order above).
    SELECT NULL::uuid, nullif(lower(btrim(c.guest_email_norm)), ''), NULL::text, c.event_id, c.created_at
      FROM public.guest_comp_entries c
     WHERE c.brand_id = p_brand_id AND c.status IN ('active', 'checked_in')
  )
  SELECT r.account, NULL::text, NULL::text, r.event_id, r.recency FROM raw r WHERE r.account IS NOT NULL
  UNION ALL
  SELECT NULL::uuid, 'email', r.email, r.event_id, r.recency FROM raw r
   WHERE r.account IS NULL AND r.email IS NOT NULL AND r.email <> '' AND position('@' IN r.email) > 1
  UNION ALL
  SELECT NULL::uuid, 'phone', r.phone, r.event_id, r.recency FROM raw r
   WHERE r.account IS NULL AND r.phone IS NOT NULL
$fn$;

-- ── Which contacts an account owns: the #4063 rule, never a copy of it ─────
-- public.account_owns_contact is the single ownership predicate (#4063). This
-- wrapper only gathers candidate (account, contact) pairs from every place the
-- predicate reads (claim contacts, verified phones, GoTrue identities) and
-- keeps a pair only when the predicate says yes, so a wide candidate list can
-- never admit more than the predicate does. p_user_ids narrows to those
-- accounts; p_emails (lower-cased) / p_phones (E.164 keys) narrow to those
-- contacts; give either or both. auth.identities is read only where it exists
-- (the CI image has none); the predicate fails closed there on its own.
CREATE OR REPLACE FUNCTION private.issue_4962_owned_contacts(
  p_user_ids uuid[], p_emails text[] DEFAULT NULL, p_phones text[] DEFAULT NULL
) RETURNS TABLE(user_id uuid, channel text, contact text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  v_by_user boolean := p_user_ids IS NOT NULL;
  v_by_contact boolean := p_emails IS NOT NULL OR p_phones IS NOT NULL;
  v_emails text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_emails, '{}'::text[])) x WHERE x IS NOT NULL AND x <> '');
  v_phones text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_phones, '{}'::text[])) x WHERE x IS NOT NULL AND x <> '');
  v_phone_expr text := CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = to_regclass('auth.users') AND a.attname = 'phone' AND a.attnum > 0 AND NOT a.attisdropped)
    THEN 'COALESCE(i.identity_data->>''phone'', u.phone)' ELSE 'i.identity_data->>''phone''' END;
  v_sql text;
BEGIN
  IF NOT v_by_user AND NOT v_by_contact THEN RETURN; END IF;
  IF v_by_user AND cardinality(p_user_ids) = 0 THEN RETURN; END IF;
  IF v_by_contact AND cardinality(v_emails) = 0 AND cardinality(v_phones) = 0 THEN RETURN; END IF;
  -- Each source is filtered by the accounts and/or the contacts asked about.
  v_sql := format($q$
    SELECT c.user_id, c.channel, c.value FROM public.account_claim_contacts c
     WHERE c.revoked_at IS NULL AND %s AND %s
    UNION ALL
    SELECT v.user_id, 'phone', v.phone_e164 FROM public.verified_phone_identities v WHERE %s AND %s
  $q$,
    CASE WHEN v_by_user THEN 'c.user_id = ANY($1)' ELSE 'true' END,
    CASE WHEN v_by_contact
      THEN '((c.channel = ''email'' AND c.value = ANY($2)) OR (c.channel = ''phone'' AND c.value = ANY($3)))'
      ELSE 'true' END,
    CASE WHEN v_by_user THEN 'v.user_id = ANY($1)' ELSE 'true' END,
    CASE WHEN v_by_contact THEN 'v.phone_e164 = ANY($3)' ELSE 'true' END);
  IF to_regclass('auth.identities') IS NOT NULL THEN
    v_sql := v_sql || format($q$
    UNION ALL
    SELECT i.user_id, 'email', lower(btrim(i.identity_data->>'email')) FROM auth.identities i WHERE %s AND %s
    UNION ALL
    SELECT i.user_id, 'phone', public.issue_4273_phone_key(%s)
      FROM auth.identities i JOIN auth.users u ON u.id = i.user_id
     WHERE i.provider = 'phone' AND %s AND %s
    $q$,
      CASE WHEN v_by_user THEN 'i.user_id = ANY($1)' ELSE 'true' END,
      CASE WHEN v_by_contact THEN 'lower(btrim(i.identity_data->>''email'')) = ANY($2)' ELSE 'true' END,
      v_phone_expr,
      CASE WHEN v_by_user THEN 'i.user_id = ANY($1)' ELSE 'true' END,
      CASE WHEN v_by_contact THEN format('public.issue_4273_phone_key(%s) = ANY($3)', v_phone_expr) ELSE 'true' END);
  END IF;
  -- The decision is the canonical predicate's alone.
  RETURN QUERY EXECUTE
    'SELECT DISTINCT k.user_id, k.channel, k.contact FROM (' || v_sql || ') k(user_id, channel, contact)
      WHERE k.user_id IS NOT NULL AND k.contact IS NOT NULL AND k.contact <> ''''
        AND public.account_owns_contact(k.user_id,
              CASE WHEN k.channel = ''email'' THEN k.contact END,
              CASE WHEN k.channel = ''phone'' THEN k.contact END)'
    USING p_user_ids, v_emails, v_phones;
END;
$fn$;

-- The accounts behind that attendance: named accounts, plus accounts that own
-- the same email or phone (issue_4962_owned_contacts, i.e. account_owns_contact).
-- With p_candidates, only those accounts.
CREATE OR REPLACE FUNCTION private.issue_4962_brand_attendee_accounts(
  p_brand_id uuid, p_candidates uuid[] DEFAULT NULL
) RETURNS TABLE(user_id uuid, event_id uuid, recency timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  WITH a AS MATERIALIZED (
    SELECT * FROM private.issue_4962_brand_attendance(p_brand_id)
     WHERE p_candidates IS NULL OR cardinality(p_candidates) > 0
  ), owned AS MATERIALIZED (
    SELECT o.user_id, o.channel, o.contact
      FROM private.issue_4962_owned_contacts(
        p_candidates,
        ARRAY(SELECT DISTINCT a.contact FROM a WHERE a.channel = 'email'),
        ARRAY(SELECT DISTINCT a.contact FROM a WHERE a.channel = 'phone')) o
     WHERE EXISTS (SELECT 1 FROM a WHERE a.channel IS NOT NULL)
  )
  SELECT a.user_id, a.event_id, a.recency FROM a
   WHERE a.user_id IS NOT NULL AND (p_candidates IS NULL OR a.user_id = ANY(p_candidates))
  UNION ALL
  SELECT o.user_id, a.event_id, a.recency
    FROM a JOIN owned o ON o.channel = a.channel AND o.contact = a.contact
$fn$;

-- The brands whose own events hold attendance under these contacts (a row
-- with no account). Used only to mark brands dirty.
CREATE OR REPLACE FUNCTION private.issue_4962_contact_brands(p_emails text[], p_phones text[])
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  WITH em AS (SELECT ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_emails, '{}'::text[])) x WHERE x IS NOT NULL AND x <> '') AS v),
       ph AS (SELECT ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_phones, '{}'::text[])) x WHERE x IS NOT NULL AND x <> '') AS v)
  SELECT COALESCE(array_agg(DISTINCT b.brand_id) FILTER (WHERE b.brand_id IS NOT NULL), '{}'::uuid[]) FROM (
    SELECT e.brand_id FROM em, ph, public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE o.buyer_user_id IS NULL AND (lower(btrim(o.buyer_email)) = ANY(em.v)
        OR public.issue_4273_phone_key(COALESCE(o.buyer_phone_e164, o.buyer_phone)) = ANY(ph.v))
    UNION SELECT e.brand_id FROM em, ph, public.tickets t JOIN public.events e ON e.id = t.event_id
     WHERE t.holder_user_id IS NULL AND (lower(btrim(t.holder_email)) = ANY(em.v)
        OR public.issue_4273_phone_key(t.holder_phone_e164) = ANY(ph.v))
    UNION SELECT e.brand_id FROM em, ph, public.event_rsvps r JOIN public.events e ON e.id = r.event_id
     WHERE r.user_id IS NULL AND (lower(btrim(r.guest_email)) = ANY(em.v) OR public.issue_4273_phone_key(r.guest_phone) = ANY(ph.v))
    UNION SELECT e.brand_id FROM em, ph, public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
      JOIN public.events e ON e.id = r.event_id
     WHERE g.matched_user_id IS NULL AND (lower(btrim(g.email)) = ANY(em.v) OR public.issue_4273_phone_key(g.phone) = ANY(ph.v))
    UNION SELECT v.brand_id FROM em, ph, public.reservations v
     WHERE v.consumer_user_id IS NULL AND (lower(btrim(v.guest_email)) = ANY(em.v)
        OR public.issue_4273_phone_key(v.guest_phone_e164) = ANY(ph.v))
    UNION SELECT l.brand_id FROM ph, public.venue_guest_list_entries l
     WHERE l.status = 'on_list' AND public.issue_4273_phone_key(l.phone_e164) = ANY(ph.v)
    UNION SELECT c.brand_id FROM em, public.guest_comp_entries c
     WHERE c.status IN ('active', 'checked_in') AND lower(btrim(c.guest_email_norm)) = ANY(em.v)
  ) b
  WHERE cardinality((SELECT v FROM em)) > 0 OR cardinality((SELECT v FROM ph)) > 0
$fn$;

-- The brands whose own events these accounts attended (named, or under a
-- contact the account owns by account_owns_contact). Used to mark the right
-- brands dirty.
CREATE OR REPLACE FUNCTION private.issue_4962_attendee_brands(p_user_ids uuid[])
RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  v_users uuid[] := ARRAY(SELECT DISTINCT u FROM unnest(COALESCE(p_user_ids, '{}'::uuid[])) u WHERE u IS NOT NULL);
  v_emails text[]; v_phones text[]; v_brands uuid[];
BEGIN
  IF cardinality(v_users) = 0 THEN RETURN '{}'::uuid[]; END IF;
  SELECT COALESCE(array_agg(DISTINCT o.contact) FILTER (WHERE o.channel = 'email'), '{}'),
         COALESCE(array_agg(DISTINCT o.contact) FILTER (WHERE o.channel = 'phone'), '{}')
    INTO v_emails, v_phones
    FROM private.issue_4962_owned_contacts(v_users) o;
  SELECT COALESCE(array_agg(DISTINCT b.brand_id), '{}') INTO v_brands FROM (
    SELECT e.brand_id FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE o.buyer_user_id = ANY(v_users)
    UNION SELECT e.brand_id FROM public.tickets t JOIN public.events e ON e.id = t.event_id
     WHERE t.holder_user_id = ANY(v_users)
    UNION SELECT e.brand_id FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id
     WHERE r.user_id = ANY(v_users)
    UNION SELECT e.brand_id FROM public.event_rsvp_guests g JOIN public.event_rsvps r ON r.id = g.rsvp_id
      JOIN public.events e ON e.id = r.event_id
     WHERE g.matched_user_id = ANY(v_users)
    UNION SELECT v.brand_id FROM public.reservations v
     WHERE v.consumer_user_id = ANY(v_users)
    UNION SELECT unnest(private.issue_4962_contact_brands(v_emails, v_phones))
  ) b WHERE b.brand_id IS NOT NULL;
  RETURN v_brands;
END;
$fn$;

-- ── Every link into a brand's extended circle, best link per person ────────
-- tier 0 = went to the brand's own event (only while
-- brand_circle_extended_default_on_v1 is on: with it off the circle is
-- exactly #1777's); 1 = paired with a follower;
-- 2 = friends with a follower; 3 = friend of a friend; 4 = went to the same
-- paid event as a follower. Roots are the brand's eligible followers and Book
-- people. Without candidates the whole circle is built (refresh); with
-- candidates every branch starts from them, so a per-person or per-send check
-- costs the candidates' own links, never the whole graph.
CREATE OR REPLACE FUNCTION private.issue_4962_extended_links(
  p_brand_id uuid, p_candidates uuid[] DEFAULT NULL
) RETURNS TABLE(user_id uuid, tier integer, root_id uuid, event_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  v_paths text;
  v_sql text;
  v_default_on boolean := private.issue_4962_extended_default_on();
  v_tier0 text;
BEGIN
  IF p_candidates IS NOT NULL AND cardinality(p_candidates) = 0 THEN
    RETURN;
  END IF;
  v_tier0 := CASE WHEN v_default_on THEN
      'SELECT NULL::uuid AS root_id, a.user_id AS target_id, 0 AS tier, a.recency, a.event_id
         FROM private.issue_4962_brand_attendee_accounts($1, $2) a'
    ELSE
      'SELECT NULL::uuid AS root_id, NULL::uuid AS target_id, 0 AS tier, NULL::timestamptz AS recency, NULL::uuid AS event_id
        WHERE false'
    END;
  -- Roots are the brand's followers and Book people; their eligibility (and
  -- exits) is checked below only for the roots a path actually uses.

  IF p_candidates IS NULL THEN
    v_paths := $q$
    roots AS MATERIALIZED (
      SELECT bf.user_id FROM public.brand_follows bf WHERE bf.brand_id = $1
      UNION
      SELECT bp.linked_user_id FROM public.brand_people bp
       WHERE bp.brand_id = $1 AND bp.record_status = 'active'
         AND bp.deleted_at IS NULL AND bp.linked_user_id IS NOT NULL
    ),
    accepted_edges AS MATERIALIZED (
      SELECT f.user_id AS a, f.friend_user_id AS b, f.updated_at AS recency
        FROM public.friends f WHERE f.status = 'accepted' AND f.deleted_at IS NULL
      UNION ALL
      SELECT f.friend_user_id, f.user_id, f.updated_at
        FROM public.friends f WHERE f.status = 'accepted' AND f.deleted_at IS NULL
    ),
    paid_attendance AS MATERIALIZED (
      SELECT o.buyer_user_id AS user_id, o.event_id,
        COALESCE(max(ed.end_at), max(o.created_at)) AS recency
        FROM public.orders o
        JOIN public.events ev ON ev.id = o.event_id
        LEFT JOIN public.event_dates ed ON ed.event_id = ev.id
       WHERE o.buyer_user_id IS NOT NULL
         AND o.payment_status IN ('paid', 'partial_refund')
         AND ev.event_type IN ('event', 'trip') AND ev.deleted_at IS NULL
         AND ev.status IN ('scheduled', 'live', 'ended')
         AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.event_id = o.event_id
                       AND t.approval_status IN ('auto', 'approved') AND t.status IN ('valid', 'used'))
       GROUP BY o.buyer_user_id, o.event_id
    ),
    paths AS MATERIALIZED (
      $q$ || v_tier0 || $q$
      UNION ALL
      SELECT r.user_id, p.user_b_id, 1, p.created_at, NULL::uuid
        FROM roots r JOIN public.pairings p ON p.user_a_id = r.user_id
      UNION ALL
      SELECT r.user_id, p.user_a_id, 1, p.created_at, NULL::uuid
        FROM roots r JOIN public.pairings p ON p.user_b_id = r.user_id
      UNION ALL
      SELECT r.user_id, ae.b, 2, ae.recency, NULL::uuid
        FROM roots r JOIN accepted_edges ae ON ae.a = r.user_id
      UNION ALL
      SELECT r.user_id, second.b, 3, GREATEST(first.recency, second.recency), NULL::uuid
        FROM roots r
        JOIN accepted_edges first ON first.a = r.user_id
        JOIN accepted_edges second ON second.a = first.b AND second.b <> r.user_id
       WHERE NOT EXISTS (SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id = r.user_id AND bu.blocked_id = first.b) OR (bu.blocker_id = first.b AND bu.blocked_id = r.user_id))
         AND NOT EXISTS (SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id = first.b AND bu.blocked_id = second.b) OR (bu.blocker_id = second.b AND bu.blocked_id = first.b))
      UNION ALL
      SELECT r.user_id, other.user_id, 4, GREATEST(mine.recency, other.recency), mine.event_id
        FROM roots r
        JOIN paid_attendance mine ON mine.user_id = r.user_id
        JOIN paid_attendance other ON other.event_id = mine.event_id AND other.user_id <> r.user_id
    )$q$;
  ELSE
    v_paths := $q$
    roots AS MATERIALIZED (
      SELECT bf.user_id FROM public.brand_follows bf WHERE bf.brand_id = $1
      UNION
      SELECT bp.linked_user_id FROM public.brand_people bp
       WHERE bp.brand_id = $1 AND bp.record_status = 'active'
         AND bp.deleted_at IS NULL AND bp.linked_user_id IS NOT NULL
    ),
    cands AS MATERIALIZED (SELECT DISTINCT unnest($2::uuid[]) AS user_id),
    cand_edges AS MATERIALIZED (
      SELECT f.friend_user_id AS a, f.user_id AS b, f.updated_at AS recency
        FROM public.friends f JOIN cands c ON c.user_id = f.user_id
       WHERE f.status = 'accepted' AND f.deleted_at IS NULL
      UNION ALL
      SELECT f.user_id, f.friend_user_id, f.updated_at
        FROM public.friends f JOIN cands c ON c.user_id = f.friend_user_id
       WHERE f.status = 'accepted' AND f.deleted_at IS NULL
    ),
    cand_attendance AS MATERIALIZED (
      SELECT o.buyer_user_id AS user_id, o.event_id,
        COALESCE(max(ed.end_at), max(o.created_at)) AS recency
        FROM cands c
        JOIN public.orders o ON o.buyer_user_id = c.user_id
        JOIN public.events ev ON ev.id = o.event_id
        LEFT JOIN public.event_dates ed ON ed.event_id = ev.id
       WHERE o.payment_status IN ('paid', 'partial_refund')
         AND ev.event_type IN ('event', 'trip') AND ev.deleted_at IS NULL
         AND ev.status IN ('scheduled', 'live', 'ended')
         AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.event_id = o.event_id
                       AND t.approval_status IN ('auto', 'approved') AND t.status IN ('valid', 'used'))
       GROUP BY o.buyer_user_id, o.event_id
    ),
    root_attendance AS MATERIALIZED (
      SELECT o.buyer_user_id AS user_id, o.event_id,
        COALESCE(max(ed.end_at), max(o.created_at)) AS recency
        FROM (SELECT DISTINCT ca.event_id FROM cand_attendance ca) ce
        JOIN public.orders o ON o.event_id = ce.event_id
        JOIN roots r ON r.user_id = o.buyer_user_id
        JOIN public.events ev ON ev.id = o.event_id
        LEFT JOIN public.event_dates ed ON ed.event_id = ev.id
       WHERE o.payment_status IN ('paid', 'partial_refund')
         AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.order_id = o.id AND t.event_id = o.event_id
                       AND t.approval_status IN ('auto', 'approved') AND t.status IN ('valid', 'used'))
       GROUP BY o.buyer_user_id, o.event_id
    ),
    paths AS MATERIALIZED (
      $q$ || v_tier0 || $q$
      UNION ALL
      SELECT r.user_id, p.user_b_id, 1, p.created_at, NULL::uuid
        FROM cands c JOIN public.pairings p ON p.user_b_id = c.user_id
        JOIN roots r ON r.user_id = p.user_a_id
      UNION ALL
      SELECT r.user_id, p.user_a_id, 1, p.created_at, NULL::uuid
        FROM cands c JOIN public.pairings p ON p.user_a_id = c.user_id
        JOIN roots r ON r.user_id = p.user_b_id
      UNION ALL
      SELECT r.user_id, ce.b, 2, ce.recency, NULL::uuid
        FROM cand_edges ce JOIN roots r ON r.user_id = ce.a
      UNION ALL
      SELECT r.user_id, second.b, 3, GREATEST(first.recency, second.recency), NULL::uuid
        FROM cand_edges second
        JOIN public.friends f ON f.status = 'accepted' AND f.deleted_at IS NULL
         AND (f.user_id = second.a OR f.friend_user_id = second.a)
        CROSS JOIN LATERAL (SELECT CASE WHEN f.user_id = second.a THEN f.friend_user_id ELSE f.user_id END AS root, f.updated_at AS recency) first
        JOIN roots r ON r.user_id = first.root AND r.user_id <> second.b
       WHERE NOT EXISTS (SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id = r.user_id AND bu.blocked_id = second.a) OR (bu.blocker_id = second.a AND bu.blocked_id = r.user_id))
         AND NOT EXISTS (SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id = second.a AND bu.blocked_id = second.b) OR (bu.blocker_id = second.b AND bu.blocked_id = second.a))
      UNION ALL
      SELECT r.user_id, other.user_id, 4, GREATEST(mine.recency, other.recency), mine.event_id
        FROM cand_attendance other
        JOIN root_attendance mine ON mine.event_id = other.event_id AND mine.user_id <> other.user_id
        JOIN roots r ON r.user_id = mine.user_id
    )$q$;
  END IF;

  v_sql := 'WITH ' || v_paths || $q$,
    live_roots AS MATERIALIZED (
      SELECT e.user_id FROM private.issue_4962_eligible(
        ARRAY(SELECT DISTINCT p.root_id FROM paths p WHERE p.root_id IS NOT NULL)) e
       WHERE NOT EXISTS (SELECT 1 FROM public.brand_circle_exits bx
                          WHERE bx.brand_id = $1 AND bx.user_id = e.user_id
                            AND bx.visibility_exited_at IS NOT NULL)
    )
    SELECT DISTINCT ON (ep.target_id) ep.target_id, ep.tier, ep.root_id, ep.event_id
      FROM paths ep
      LEFT JOIN live_roots lr ON lr.user_id = ep.root_id
      LEFT JOIN public.brand_circle_preferences pref ON pref.user_id = ep.target_id
     WHERE ep.target_id IS NOT NULL
       AND (ep.root_id IS NULL OR (lr.user_id IS NOT NULL AND ep.target_id <> ep.root_id))
       AND ((pref.user_id IS NULL AND $3)
            OR (pref.extended_brand_reach_enabled IS TRUE AND pref.extended_brand_reach_decided_at IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.blocked_users bu
             WHERE bu.blocker_id = ep.root_id AND bu.blocked_id = ep.target_id)
       AND NOT EXISTS (SELECT 1 FROM public.blocked_users bu
             WHERE bu.blocker_id = ep.target_id AND bu.blocked_id = ep.root_id)
       AND NOT EXISTS (SELECT 1 FROM public.brand_people bp WHERE bp.brand_id = $1
             AND bp.linked_user_id = ep.target_id AND bp.record_status = 'active' AND bp.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.brand_follows bf WHERE bf.brand_id = $1 AND bf.user_id = ep.target_id)
       AND NOT EXISTS (SELECT 1 FROM public.brand_circle_exits bx WHERE bx.brand_id = $1
             AND bx.user_id = ep.target_id AND bx.visibility_exited_at IS NOT NULL)
     ORDER BY ep.target_id, ep.tier, ep.recency DESC NULLS LAST, ep.root_id NULLS FIRST
  $q$;
  RETURN QUERY EXECUTE v_sql USING p_brand_id, p_candidates, v_default_on;
END;
$fn$;

-- ── R1: the one membership resolver (same signature and output) ─────────────
CREATE OR REPLACE FUNCTION public.issue_1777_resolve_brand_circle_members(
  p_brand_id uuid,
  p_ring text,
  p_candidate_user_ids uuid[] DEFAULT NULL
)
RETURNS TABLE(user_id uuid,ring text,display_name text,avatar_url text,reason_code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=public,extensions,pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  IF p_ring IN ('all','follower') THEN
    RETURN QUERY
    SELECT e.user_id,'follower'::text,e.display_name,e.avatar_url,'follows_brand'::text
      FROM private.issue_4962_eligible(ARRAY(
        SELECT bf.user_id FROM public.brand_follows bf
         WHERE bf.brand_id=p_brand_id
           AND (p_candidate_user_ids IS NULL OR bf.user_id=ANY(p_candidate_user_ids)))) e
     WHERE NOT EXISTS(SELECT 1 FROM public.brand_people bp WHERE bp.brand_id=p_brand_id AND bp.record_status='active' AND bp.deleted_at IS NULL AND bp.linked_user_id=e.user_id)
       AND NOT EXISTS(SELECT 1 FROM public.brand_circle_exits bx WHERE bx.brand_id=p_brand_id AND bx.user_id=e.user_id AND bx.visibility_exited_at IS NOT NULL);
  END IF;
  IF p_ring IN ('all','extended') THEN
    RETURN QUERY
    SELECT e.user_id,'extended'::text,e.display_name,e.avatar_url,'extended_circle'::text
      FROM private.issue_4962_eligible(ARRAY(
        SELECT l.user_id FROM private.issue_4962_extended_links(p_brand_id,p_candidate_user_ids) l)) e;
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_1777_resolve_brand_circle_members(uuid,text,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_1777_resolve_brand_circle_members(uuid,text,uuid[]) TO service_role;

-- ── Why each person is in the circle (send-time only, never stored) ────────
CREATE OR REPLACE FUNCTION public.issue_4962_circle_reasons(p_brand_id uuid, p_user_ids uuid[])
RETURNS TABLE(user_id uuid, reason text, event_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  SELECT l.user_id,
    CASE l.tier
      WHEN 0 THEN 'attended_brand_event'
      WHEN 1 THEN 'friend_follows'
      WHEN 2 THEN 'friend_follows'
      WHEN 3 THEN 'friend_of_friend_follows'
      ELSE 'went_with_follower'
    END,
    CASE WHEN l.tier = 0 THEN left(regexp_replace(btrim(ev.title), '[[:cntrl:]]', ' ', 'g'), 120) END
  FROM private.issue_4962_extended_links(p_brand_id,
    CASE WHEN cardinality(COALESCE(p_user_ids, '{}'::uuid[])) > 1000 THEN NULL::uuid[]
         ELSE COALESCE(p_user_ids, '{}'::uuid[]) END) l
  LEFT JOIN public.events ev ON ev.id = l.event_id AND ev.deleted_at IS NULL
  WHERE l.user_id = ANY(COALESCE(p_user_ids, '{}'::uuid[]))
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_circle_reasons(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4962_circle_reasons(uuid, uuid[]) TO service_role;

-- ── Impacted brands: + brands whose own events the users attended ──────────
-- The 20270626001777 body, plus attendee_brands (named, or a contact the
-- account owns by account_owns_contact), so a profiles change marks those
-- brands dirty. Proofs themselves (verified_phone_identities,
-- account_claim_contacts) mark them through issue_4962_attendance_source_change.
CREATE OR REPLACE FUNCTION public.issue_1777_impacted_brands(p_user_ids uuid[],p_brand_ids uuid[],p_event_ids uuid[])
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=public,pg_temp
AS $function$
WITH users AS (SELECT DISTINCT u FROM unnest(COALESCE(p_user_ids,'{}'::uuid[])) u WHERE u IS NOT NULL),
events AS (SELECT DISTINCT e FROM unnest(COALESCE(p_event_ids,'{}'::uuid[])) e WHERE e IS NOT NULL),
brands AS (SELECT DISTINCT b FROM unnest(COALESCE(p_brand_ids,'{}'::uuid[])) b WHERE b IS NOT NULL),
graph_one AS (
  SELECT u.u AS source,u.u AS related FROM users u
  UNION SELECT u.u,p.user_b_id FROM users u JOIN public.pairings p ON p.user_a_id=u.u
  UNION SELECT u.u,p.user_a_id FROM users u JOIN public.pairings p ON p.user_b_id=u.u
  UNION SELECT u.u,f.friend_user_id FROM users u JOIN public.friends f ON f.user_id=u.u AND f.status='accepted' AND f.deleted_at IS NULL
  UNION SELECT u.u,f.user_id FROM users u JOIN public.friends f ON f.friend_user_id=u.u AND f.status='accepted' AND f.deleted_at IS NULL
),
graph_two AS (
  SELECT related FROM graph_one
  UNION SELECT p.user_b_id FROM graph_one g JOIN public.pairings p ON p.user_a_id=g.related
  UNION SELECT p.user_a_id FROM graph_one g JOIN public.pairings p ON p.user_b_id=g.related
  UNION SELECT f.friend_user_id FROM graph_one g JOIN public.friends f ON f.user_id=g.related AND f.status='accepted' AND f.deleted_at IS NULL
  UNION SELECT f.user_id FROM graph_one g JOIN public.friends f ON f.friend_user_id=g.related AND f.status='accepted' AND f.deleted_at IS NULL
),
event_people AS (
  SELECT DISTINCT o.buyer_user_id AS user_id FROM public.orders o JOIN events e ON e.e=o.event_id WHERE o.buyer_user_id IS NOT NULL
  UNION SELECT DISTINCT o2.buyer_user_id FROM public.orders o1 JOIN users u ON u.u=o1.buyer_user_id JOIN public.orders o2 ON o2.event_id=o1.event_id WHERE o2.buyer_user_id IS NOT NULL
),
related AS (SELECT related AS user_id FROM graph_two UNION SELECT user_id FROM event_people UNION SELECT u FROM users),
all_brands AS (
  SELECT b AS brand_id FROM brands
  UNION SELECT ev.brand_id FROM public.events ev JOIN events e ON e.e=ev.id
  UNION SELECT bf.brand_id FROM public.brand_follows bf JOIN related r ON r.user_id=bf.user_id
  UNION SELECT bp.brand_id FROM public.brand_people bp JOIN related r ON r.user_id=bp.linked_user_id WHERE bp.record_status='active' AND bp.deleted_at IS NULL
  UNION SELECT rm.brand_id FROM public.brand_reach_members rm JOIN users u ON u.u=rm.user_id
  UNION SELECT unnest(private.issue_4962_attendee_brands(array(SELECT u FROM users)))
)
SELECT COALESCE(array_agg(DISTINCT brand_id),'{}'::uuid[]) FROM all_brands WHERE brand_id IS NOT NULL;
$function$;

-- ── New sources: attendance rows and verified phones ────────────────────────
-- Own trigger function (issue_1777_after_source_change belongs to #4943 and
-- its 13-trigger count is asserted). Same contract as #4943's trigger: it only
-- appends to brand_reach_dirty_queue, and a failure opens the reach circuit
-- (every brand refreshes) and never blocks the write.
CREATE OR REPLACE FUNCTION public.issue_4962_attendance_source_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp
AS $fn$
DECLARE
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_brands uuid[] := '{}'; v_users uuid[] := '{}'; v_emails text[] := '{}'; v_phones text[] := '{}';
  v_dropped uuid[];
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'feature_flags' THEN
      IF COALESCE(v_new->>'flag_key', v_old->>'flag_key') <> 'brand_circle_extended_default_on_v1' THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
      END IF;
      SELECT COALESCE(array_agg(id), '{}') INTO v_brands FROM public.brands WHERE deleted_at IS NULL;
      -- Turning the default off drops everyone without an explicit "on" now.
      IF COALESCE((v_new->>'is_enabled')::boolean, false) IS NOT TRUE THEN
        DELETE FROM public.brand_reach_members rm
         WHERE rm.ring = 'extended'
           AND NOT EXISTS (SELECT 1 FROM public.brand_circle_preferences p
                            WHERE p.user_id = rm.user_id AND p.extended_brand_reach_enabled IS TRUE);
      END IF;
    ELSIF TG_TABLE_NAME IN ('verified_phone_identities', 'account_claim_contacts') THEN
      -- A proved contact (account_owns_contact reads both tables) can add or
      -- remove the person's attendance at brands' own events.
      v_users := ARRAY_REMOVE(ARRAY[NULLIF(v_old->>'user_id','')::uuid, NULLIF(v_new->>'user_id','')::uuid], NULL);
      IF TG_TABLE_NAME = 'verified_phone_identities' THEN
        v_phones := ARRAY_REMOVE(ARRAY[v_old->>'phone_e164', v_new->>'phone_e164'], NULL);
      ELSE
        v_emails := ARRAY_REMOVE(ARRAY[CASE WHEN v_old->>'channel' = 'email' THEN v_old->>'value' END,
                                       CASE WHEN v_new->>'channel' = 'email' THEN v_new->>'value' END], NULL);
        v_phones := ARRAY_REMOVE(ARRAY[CASE WHEN v_old->>'channel' = 'phone' THEN v_old->>'value' END,
                                       CASE WHEN v_new->>'channel' = 'phone' THEN v_new->>'value' END], NULL);
      END IF;
      v_brands := private.issue_4962_attendee_brands(v_users)
        || private.issue_4962_contact_brands(v_emails, v_phones);
      -- Gaining a proof only adds. Losing or changing one may take the person
      -- out of a brand at once; every brand whose row goes is marked dirty
      -- too, so the refresh puts back each circle they still belong to.
      IF TG_OP <> 'INSERT' THEN
        WITH gone AS (
          DELETE FROM public.brand_reach_members rm
           WHERE rm.user_id = ANY(v_users) AND rm.ring = 'extended'
          RETURNING rm.brand_id
        ) SELECT COALESCE(array_agg(DISTINCT gone.brand_id), '{}') INTO v_dropped FROM gone;
        v_brands := v_brands || v_dropped;
      END IF;
    ELSIF TG_TABLE_NAME = 'event_rsvps' THEN
      SELECT COALESCE(array_agg(DISTINCT e.brand_id), '{}') INTO v_brands FROM public.events e
       WHERE e.id IN (NULLIF(v_old->>'event_id','')::uuid, NULLIF(v_new->>'event_id','')::uuid);
    ELSIF TG_TABLE_NAME = 'tickets' THEN
      SELECT COALESCE(array_agg(DISTINCT e.brand_id), '{}') INTO v_brands FROM public.events e
       WHERE e.id IN (NULLIF(v_old->>'event_id','')::uuid, NULLIF(v_new->>'event_id','')::uuid);
    ELSIF TG_TABLE_NAME = 'event_rsvp_guests' THEN
      SELECT COALESCE(array_agg(DISTINCT e.brand_id), '{}') INTO v_brands
        FROM public.event_rsvps r JOIN public.events e ON e.id = r.event_id
       WHERE r.id IN (NULLIF(v_old->>'rsvp_id','')::uuid, NULLIF(v_new->>'rsvp_id','')::uuid);
    ELSE
      -- reservations, venue_guest_list_entries, guest_comp_entries carry brand_id.
      v_brands := ARRAY_REMOVE(ARRAY[NULLIF(v_old->>'brand_id','')::uuid, NULLIF(v_new->>'brand_id','')::uuid], NULL);
    END IF;
    -- #4943 contract: append to the queue only; the refresh batch is the
    -- single writer of brand_reach_refresh_state (no shared-row write here).
    INSERT INTO public.brand_reach_dirty_queue(brand_id, scope)
    SELECT DISTINCT b, 'extended' FROM unnest(COALESCE(v_brands, '{}'::uuid[])) AS b WHERE b IS NOT NULL;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.brand_reach_control(singleton,circuit_open,opened_at,safe_reason_code,updated_at)
      VALUES(true,true,statement_timestamp(),'authority_unavailable',statement_timestamp())
      ON CONFLICT(singleton) DO UPDATE SET circuit_open=true,opened_at=statement_timestamp(),safe_reason_code='authority_unavailable',updated_at=statement_timestamp();
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RAISE WARNING 'issue_4962_reach_invalidation_failed';
  END;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_attendance_source_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4962_event_rsvps_source ON public.event_rsvps;
CREATE TRIGGER issue_4962_event_rsvps_source
AFTER INSERT OR DELETE OR UPDATE OF event_id, user_id, rsvp_status, approval_status, guest_email, guest_phone
ON public.event_rsvps FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_event_rsvp_guests_source ON public.event_rsvp_guests;
CREATE TRIGGER issue_4962_event_rsvp_guests_source
AFTER INSERT OR DELETE OR UPDATE OF rsvp_id, matched_user_id, email, phone
ON public.event_rsvp_guests FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_reservations_source ON public.reservations;
CREATE TRIGGER issue_4962_reservations_source
AFTER INSERT OR DELETE OR UPDATE OF brand_id, consumer_user_id, status, guest_email, guest_phone_e164
ON public.reservations FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_guest_list_source ON public.venue_guest_list_entries;
CREATE TRIGGER issue_4962_guest_list_source
AFTER INSERT OR DELETE OR UPDATE OF brand_id, status, phone_e164
ON public.venue_guest_list_entries FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_guest_comps_source ON public.guest_comp_entries;
CREATE TRIGGER issue_4962_guest_comps_source
AFTER INSERT OR DELETE OR UPDATE OF brand_id, status, guest_email_norm
ON public.guest_comp_entries FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_ticket_holder_source ON public.tickets;
CREATE TRIGGER issue_4962_ticket_holder_source
AFTER UPDATE OF holder_user_id, holder_email, holder_phone_e164
ON public.tickets FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_verified_phone_source ON public.verified_phone_identities;
CREATE TRIGGER issue_4962_verified_phone_source
AFTER INSERT OR DELETE OR UPDATE OF user_id, phone_e164
ON public.verified_phone_identities FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_claim_contact_source ON public.account_claim_contacts;
CREATE TRIGGER issue_4962_claim_contact_source
AFTER INSERT OR DELETE OR UPDATE OF user_id, channel, value, revoked_at
ON public.account_claim_contacts FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();
DROP TRIGGER IF EXISTS issue_4962_default_on_flag_source ON public.feature_flags;
CREATE TRIGGER issue_4962_default_on_flag_source
AFTER INSERT OR DELETE OR UPDATE OF is_enabled
ON public.feature_flags FOR EACH ROW EXECUTE FUNCTION public.issue_4962_attendance_source_change();

-- ── R2: invite selection, Book-linked branch follows the same rule ─────────
-- The 20270812003682 body; only the two preference joins change.
CREATE OR REPLACE FUNCTION private.issue_3682_circle_invite_person_ids(
  p_brand_id uuid,
  p_rings text[]
) RETURNS SETOF uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_ring text;
  v_candidate_count integer;
BEGIN
  IF p_rings IS NULL OR cardinality(p_rings) = 0 THEN
    RETURN;
  END IF;
  FOREACH v_ring IN ARRAY p_rings LOOP
    IF v_ring NOT IN ('follower', 'extended') THEN
      RAISE EXCEPTION 'wizard_invite_selection_invalid' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  SELECT count(*)::integer INTO v_candidate_count
  FROM (
    SELECT DISTINCT bp.id
    FROM (
      SELECT r.user_id
        FROM unnest(p_rings) AS rings(ring)
        CROSS JOIN LATERAL public.issue_1777_resolve_brand_circle_members(
          p_brand_id, rings.ring, NULL) r
       WHERE NOT EXISTS (
         SELECT 1 FROM public.brand_follows bf
          WHERE bf.brand_id = p_brand_id
            AND bf.user_id = r.user_id
            AND bf.muted_until IS NOT NULL
            AND bf.muted_until > now()
       )
      UNION
      SELECT bf.user_id
        FROM public.brand_follows bf
       WHERE 'follower' = ANY (p_rings)
         AND bf.brand_id = p_brand_id
         AND (bf.muted_until IS NULL OR bf.muted_until <= now())
         AND NOT EXISTS (
           SELECT 1 FROM public.brand_circle_exits bx
            WHERE bx.brand_id = p_brand_id
              AND bx.user_id = bf.user_id
              AND bx.visibility_exited_at IS NOT NULL
         )
      UNION
      SELECT bp2.linked_user_id
        FROM public.brand_people bp2
       WHERE 'extended' = ANY (p_rings)
         AND bp2.brand_id = p_brand_id
         AND bp2.record_status = 'active'
         AND bp2.linked_user_id IS NOT NULL
         AND private.issue_4962_reach_allowed(bp2.linked_user_id)
         AND NOT EXISTS (
           SELECT 1 FROM public.brand_follows self_follow
            WHERE self_follow.brand_id = p_brand_id
              AND self_follow.user_id = bp2.linked_user_id
         )
         AND EXISTS (
           SELECT 1
             FROM public.brand_follows root_follow
             JOIN public.friends f
               ON f.status = 'accepted'
              AND f.deleted_at IS NULL
              AND (
                (f.user_id = root_follow.user_id AND f.friend_user_id = bp2.linked_user_id)
                OR (f.friend_user_id = root_follow.user_id AND f.user_id = bp2.linked_user_id)
              )
            WHERE root_follow.brand_id = p_brand_id
         )
    ) circle_users
    JOIN public.brand_people bp
      ON bp.brand_id = p_brand_id
     AND bp.linked_user_id = circle_users.user_id
     AND bp.record_status = 'active'
  ) candidates;
  IF v_candidate_count > 500 THEN
    RAISE EXCEPTION 'wizard_invite_selection_too_large' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT DISTINCT bp.id
  FROM (
    SELECT r.user_id
      FROM unnest(p_rings) AS rings(ring)
      CROSS JOIN LATERAL public.issue_1777_resolve_brand_circle_members(
        p_brand_id, rings.ring, NULL) r
     WHERE NOT EXISTS (
       SELECT 1 FROM public.brand_follows bf
        WHERE bf.brand_id = p_brand_id
          AND bf.user_id = r.user_id
          AND bf.muted_until IS NOT NULL
          AND bf.muted_until > now()
     )
    UNION
    SELECT bf.user_id
      FROM public.brand_follows bf
     WHERE 'follower' = ANY (p_rings)
       AND bf.brand_id = p_brand_id
       AND (bf.muted_until IS NULL OR bf.muted_until <= now())
       AND NOT EXISTS (
         SELECT 1 FROM public.brand_circle_exits bx
          WHERE bx.brand_id = p_brand_id
            AND bx.user_id = bf.user_id
            AND bx.visibility_exited_at IS NOT NULL
       )
    UNION
    SELECT bp2.linked_user_id
      FROM public.brand_people bp2
     WHERE 'extended' = ANY (p_rings)
       AND bp2.brand_id = p_brand_id
       AND bp2.record_status = 'active'
       AND bp2.linked_user_id IS NOT NULL
       AND private.issue_4962_reach_allowed(bp2.linked_user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.brand_follows self_follow
          WHERE self_follow.brand_id = p_brand_id
            AND self_follow.user_id = bp2.linked_user_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.brand_follows root_follow
           JOIN public.friends f
             ON f.status = 'accepted'
            AND f.deleted_at IS NULL
            AND (
              (f.user_id = root_follow.user_id AND f.friend_user_id = bp2.linked_user_id)
              OR (f.friend_user_id = root_follow.user_id AND f.user_id = bp2.linked_user_id)
            )
          WHERE root_follow.brand_id = p_brand_id
       )
  ) circle_users
  JOIN public.brand_people bp
    ON bp.brand_id = p_brand_id
   AND bp.linked_user_id = circle_users.user_id
   AND bp.record_status = 'active'
  ORDER BY bp.id;
END;
$fn$;
REVOKE ALL ON FUNCTION private.issue_3682_circle_invite_person_ids(uuid, text[])
  FROM PUBLIC, anon, authenticated;

-- ── R3: Explorer read — on by default, and says so ──────────────────────────
CREATE OR REPLACE FUNCTION public.issue_3682_explorer_friends_reach_v1(p_platform text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_user uuid := auth.uid();
  v_pref public.brand_circle_preferences%ROWTYPE;
  v_exits jsonb;
  v_default boolean := private.issue_4962_extended_default_on();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'friends_reach_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_pref FROM public.brand_circle_preferences WHERE user_id = v_user;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'brandId', b.id,
      'brandName', b.name,
      'brandSlug', b.slug,
      'photoUrl', b.profile_photo_url,
      'exitedAt', COALESCE(x.delivery_exited_at, x.visibility_exited_at)
    ) ORDER BY COALESCE(x.delivery_exited_at, x.visibility_exited_at) DESC, b.id), '[]'::jsonb)
    INTO v_exits
    FROM public.brand_circle_exits x
    JOIN public.brands b ON b.id = x.brand_id AND b.deleted_at IS NULL
   WHERE x.user_id = v_user;
  RETURN jsonb_build_object(
    'controlsLive', public.issue_3682_friends_reach_controls_live(p_platform),
    'extendedEnabled', CASE WHEN v_pref.user_id IS NULL THEN v_default
                            ELSE COALESCE(v_pref.extended_brand_reach_enabled, false) END,
    'isDefault', v_pref.user_id IS NULL,
    'defaultOn', v_default,
    'decidedAt', v_pref.extended_brand_reach_decided_at,
    'exits', v_exits
  );
END;
$fn$;

-- ── R4: turning off is always accepted; turning on keeps the controls rule ─
CREATE OR REPLACE FUNCTION public.issue_3682_set_friends_reach_v1(
  p_platform text, p_enabled boolean
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'friends_reach_forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_enabled AND NOT public.issue_3682_friends_reach_controls_live(p_platform) THEN
    RAISE EXCEPTION 'friends_reach_controls_not_live' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.brand_circle_preferences AS p (
    user_id, extended_brand_reach_enabled, extended_brand_reach_decided_at
  ) VALUES (v_user, p_enabled, now())
  ON CONFLICT (user_id) DO UPDATE
    SET extended_brand_reach_enabled = EXCLUDED.extended_brand_reach_enabled,
        extended_brand_reach_decided_at = EXCLUDED.extended_brand_reach_decided_at;
  RETURN public.issue_3682_explorer_friends_reach_v1(p_platform);
END;
$fn$;

-- ── Send paths: one resolve per send ────────────────────────────────────────
-- Push: the 20280401063682 body with the circle answer passed in. The 3-arg
-- form keeps working (it asks the candidate-driven resolver for one person).
CREATE OR REPLACE FUNCTION public.issue_4962_campaign_push_reason(
  p_brand_id uuid, p_user_id uuid, p_reason text, p_in_circle boolean
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_follows boolean;
BEGIN
  SELECT true INTO v_follows FROM public.brand_follows bf
   WHERE bf.brand_id = p_brand_id AND bf.user_id = p_user_id;
  v_follows := COALESCE(v_follows, false);
  IF p_reason = 'follower' AND NOT v_follows THEN
    RETURN 'unfollowed';
  END IF;
  IF v_follows AND NOT public.biz_brand_follow_channel_ok(p_user_id, p_brand_id, 'push') THEN
    RETURN 'muted_or_off';
  END IF;
  IF p_reason = 'extended' AND NOT private.issue_3682_extended_reach_live() THEN
    RETURN 'circle_switched_off';
  END IF;
  IF p_reason = 'extended' AND NOT COALESCE(p_in_circle, EXISTS (
    SELECT 1 FROM public.issue_1777_resolve_brand_circle_members(
      p_brand_id, 'extended', ARRAY[p_user_id]) r WHERE r.user_id = p_user_id)) THEN
    RETURN 'left_circle';
  END IF;
  IF p_reason = 'book' AND NOT EXISTS (
    SELECT 1 FROM public.brand_people bp
     WHERE bp.brand_id = p_brand_id AND bp.linked_user_id = p_user_id
       AND bp.record_status = 'active') THEN
    RETURN 'left_book';
  END IF;
  IF EXISTS (SELECT 1 FROM public.brand_circle_exits bx
              WHERE bx.brand_id = p_brand_id AND bx.user_id = p_user_id
                AND (bx.visibility_exited_at IS NOT NULL OR bx.delivery_exited_at IS NOT NULL)) THEN
    RETURN 'delivery_denied';
  END IF;
  IF NOT public.can_send(p_user_id, 'brand_campaign_push', 'push', NULL) THEN
    RETURN 'can_send_denied';
  END IF;
  RETURN 'allowed';
END;
$fn$;
REVOKE ALL ON FUNCTION public.issue_4962_campaign_push_reason(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4962_campaign_push_reason(uuid, uuid, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_3682_campaign_push_reason(
  p_brand_id uuid, p_user_id uuid, p_reason text
) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT public.issue_4962_campaign_push_reason(p_brand_id, p_user_id, p_reason, NULL::boolean)
$fn$;
REVOKE ALL ON FUNCTION public.issue_3682_campaign_push_reason(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3682_campaign_push_reason(uuid, uuid, text) TO service_role;

-- Push worklist: the 20280405004273 body, the circle resolved once for every
-- queued friend of a follower, and each one's reason for the "why" line.
CREATE OR REPLACE FUNCTION public.biz_marketing_push_send_worklist_v1(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_campaign public.marketing_campaigns%ROWTYPE; v_work jsonb; v_event jsonb;
  v_extended uuid[]; v_members uuid[];
BEGIN
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF NOT FOUND OR v_campaign.channel <> 'push' THEN
    RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_extended := ARRAY(SELECT DISTINCT q.user_id FROM public.marketing_push_messages q
                       WHERE q.campaign_id = p_campaign_id AND q.status = 'queued' AND q.reason = 'extended');
  v_members := CASE WHEN cardinality(v_extended) = 0 THEN '{}'::uuid[] ELSE ARRAY(
    SELECT r.user_id FROM public.issue_1777_resolve_brand_circle_members(
      v_campaign.brand_id, 'extended', v_extended) r) END;
  UPDATE public.marketing_push_messages m SET
    status = 'skipped', failure_reason = d.code, updated_at = now()
  FROM (
    SELECT q.id, public.issue_4962_campaign_push_reason(v_campaign.brand_id, q.user_id, q.reason,
        CASE WHEN q.reason = 'extended' THEN q.user_id = ANY(v_members) END) AS code
      FROM public.marketing_push_messages q
     WHERE q.campaign_id = p_campaign_id AND q.status = 'queued'
  ) d
  WHERE m.id = d.id AND d.code <> 'allowed';
  SELECT jsonb_build_object('eventSlug', e.slug) INTO v_event
    FROM public.events e
   WHERE e.id = NULLIF(v_campaign.channel_payload ->> 'event_id', '')::uuid
     AND e.brand_id = v_campaign.brand_id AND e.deleted_at IS NULL;
  WITH queued AS MATERIALIZED (
    SELECT m.id, m.user_id, m.reason FROM public.marketing_push_messages m
     WHERE m.campaign_id = p_campaign_id AND m.status = 'queued'
  ), why AS MATERIALIZED (
    SELECT w.user_id, w.reason, w.event_title
      FROM public.issue_4962_circle_reasons(v_campaign.brand_id,
        ARRAY(SELECT q.user_id FROM queued q WHERE q.reason = 'extended')) w
     WHERE EXISTS (SELECT 1 FROM queued q WHERE q.reason = 'extended')
  )
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('messageId', q.id, 'userId', q.user_id,
           'reason', q.reason, 'circleReason', w.reason, 'circleEventTitle', w.event_title)) ORDER BY q.user_id), '[]'::jsonb)
    INTO v_work
    FROM queued q LEFT JOIN why w ON w.user_id = q.user_id AND q.reason = 'extended';
  RETURN jsonb_build_object(
    'brandName', (SELECT b.name FROM public.brands b WHERE b.id = v_campaign.brand_id),
    'brandSlug', (SELECT b.slug FROM public.brands b WHERE b.id = v_campaign.brand_id),
    'eventSlug', v_event ->> 'eventSlug',
    'body', v_campaign.channel_payload ->> 'body',
    'title', v_campaign.channel_payload ->> 'title',
    'work', v_work);
END;
$fn$;


-- Combined Blast audience: the 20280405004273 body; the per-recipient circle
-- check becomes one resolve per send (circle_live).
CREATE OR REPLACE FUNCTION public.biz_marketing_combined_send_audience_v1(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_campaign public.marketing_campaigns%ROWTYPE; v_actor uuid; v_execution uuid; v_rows jsonb;
BEGIN
  SELECT * INTO v_campaign FROM public.marketing_campaigns WHERE id = p_campaign_id;
  SELECT e.id, e.actor_id INTO v_execution, v_actor FROM public.marketing_book_send_executions e WHERE e.campaign_id = p_campaign_id;
  IF v_campaign.id IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'book_blast_unconfirmed' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.marketing_combined_send_skips s WHERE s.execution_id = v_execution;

  WITH sealed AS MATERIALIZED (
    SELECT t.* FROM public.marketing_book_send_targets t
     WHERE t.execution_id = v_execution AND t.outcome = 'queued'
  ), circle_live AS MATERIALIZED (
    -- #4962: one resolve for every sealed friend of a follower in this send.
    SELECT r.user_id FROM public.issue_1777_resolve_brand_circle_members(
      v_campaign.brand_id, 'extended',
      ARRAY(SELECT DISTINCT s.recipient_user_id FROM sealed s
             WHERE s.ring = 'extended' AND s.recipient_user_id IS NOT NULL)) r
  ), buyers AS MATERIALIZED (
    SELECT DISTINCT ON (lower(btrim(o.buyer_email)))
      encode(extensions.digest(convert_to(lower(btrim(o.buyer_email)), 'UTF8'), 'sha256'), 'hex') AS buyer_key,
      lower(btrim(o.buyer_email)) AS email, o.buyer_name, o.buyer_user_id,
      o.event_id, e.title AS event_title
      FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = v_campaign.brand_id AND o.payment_status IN ('paid', 'partial_refund')
       AND btrim(COALESCE(o.buyer_email, '')) <> ''
       AND EXISTS (SELECT 1 FROM sealed s WHERE s.buyer_contact_key IS NOT NULL)
     ORDER BY lower(btrim(o.buyer_email)), o.created_at DESC, o.id
  ), resolved AS MATERIALIZED (
    SELECT t.id AS target_id, 0 AS subject_rank, t.brand_person_id::text AS contact_key, p.display_name AS name,
      a.normalized_contact, NULL::uuid AS event_id, NULL::text AS event_title, 'added'::text AS receive_reason,
      t.brand_person_id, p.linked_user_id AS user_id, NULL::text AS buyer_email
      FROM sealed t
      JOIN public.brand_people p ON p.id = t.brand_person_id
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.biz_brand_person_authorized_contact_v2(
          v_campaign.brand_id, t.brand_person_id, t.channel, 'marketing_blast') c
         WHERE c.contact_method_id = t.contact_method_id AND c.allowed
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
      ) a ON true
     WHERE t.brand_person_id IS NOT NULL
    UNION ALL
    SELECT t.id, 1, t.recipient_user_id::text, COALESCE(NULLIF(btrim(pr.display_name), ''), NULLIF(btrim(pr.first_name), ''), 'Mingla member'),
      a.normalized_contact, NULL, NULL,
      CASE t.ring WHEN 'follower' THEN 'follows' ELSE 'friend_of_follower' END,
      NULL, t.recipient_user_id, NULL
      FROM sealed t
      LEFT JOIN public.profiles pr ON pr.id = t.recipient_user_id AND pr.active IS TRUE AND pr.explorer_deleted_at IS NULL
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.issue_1778_circle_authorized_contact(
          v_campaign.brand_id, t.recipient_user_id, t.channel) c
         WHERE c.allowed AND pr.id IS NOT NULL
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
           AND public.issue_1995_flags_enabled()
           AND public.issue_1778_ring_channel_enabled(
             CASE t.ring WHEN 'follower' THEN 'brand_followers' ELSE 'brand_circle_extended' END, t.channel)
           AND (
             (t.ring = 'follower' AND EXISTS (SELECT 1 FROM public.brand_follows bf
                WHERE bf.brand_id = v_campaign.brand_id AND bf.user_id = t.recipient_user_id))
             OR (t.ring = 'extended' AND private.issue_3682_extended_reach_live() AND EXISTS (
               SELECT 1 FROM circle_live cl WHERE cl.user_id = t.recipient_user_id))
           )
      ) a ON true
     WHERE t.recipient_user_id IS NOT NULL
    UNION ALL
    -- The sealed phone is the one on the orders whose digest matches, so seal and
    -- send cannot disagree. If that order is gone, this is a recorded skip.
    SELECT t.id, 2, t.buyer_contact_key, b.buyer_name, d.normalized_contact, b.event_id, b.event_title, 'bought',
      NULL, b.buyer_user_id, b.email
      FROM sealed t
      LEFT JOIN buyers b ON b.buyer_key = t.buyer_contact_key
      LEFT JOIN LATERAL (
        SELECT c.normalized_contact FROM public.issue_4273_buyer_contact_decision(
          v_campaign.brand_id, b.email,
          (SELECT btrim(o.buyer_phone_e164) FROM public.orders o JOIN public.events e ON e.id = o.event_id
            WHERE t.channel = 'sms' AND e.brand_id = v_campaign.brand_id
              AND o.payment_status IN ('paid', 'partial_refund')
              AND lower(btrim(o.buyer_email)) = b.email
              AND btrim(COALESCE(o.buyer_phone_e164, '')) <> ''
              AND t.contact_value_digest = encode(extensions.digest(convert_to(btrim(o.buyer_phone_e164), 'UTF8'), 'sha256'), 'hex')
            LIMIT 1),
          t.channel) c
         WHERE c.allowed
           AND t.contact_value_digest = encode(extensions.digest(convert_to(c.normalized_contact, 'UTF8'), 'sha256'), 'hex')
      ) d ON b.buyer_key IS NOT NULL
     WHERE t.buyer_contact_key IS NOT NULL
  ), judged AS MATERIALIZED (
    SELECT r.*,
      CASE WHEN r.normalized_contact IS NULL THEN 'no_longer_eligible'
        ELSE public.issue_4273_send_verdict(v_actor, v_campaign.brand_id, v_campaign.channel,
          r.normalized_contact, r.brand_person_id, r.user_id, r.buyer_email) END AS verdict
    FROM resolved r
  ), ranked AS MATERIALIZED (
    SELECT j.*, CASE WHEN j.verdict = 'send' THEN
        row_number() OVER (PARTITION BY j.verdict, lower(j.normalized_contact) ORDER BY j.subject_rank, j.target_id)
      END AS address_rank
    FROM judged j
  ), recorded AS (
    INSERT INTO public.marketing_combined_send_skips(execution_id, target_id, reason, host_visible)
    SELECT v_execution, x.target_id,
      CASE WHEN x.verdict = 'send' THEN 'address_duplicate' ELSE x.verdict END,
      x.verdict IN ('no_longer_eligible', 'identity_blocked')
    FROM ranked x WHERE x.verdict <> 'send' OR x.address_rank > 1
    RETURNING 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'contact_key', x.contact_key,
    'display_name', COALESCE(NULLIF(btrim(x.name), ''), 'there'),
    'first_name', COALESCE(NULLIF(split_part(btrim(COALESCE(x.name, '')), ' ', 1), ''), 'there'),
    'raw_email', CASE WHEN v_campaign.channel = 'email' THEN x.normalized_contact END,
    'raw_phone', CASE WHEN v_campaign.channel = 'sms' THEN x.normalized_contact END,
    'order_count', 0, 'total_spend_minor', 0, 'total_spend_currency', 'USD',
    'last_event_id', x.event_id, 'last_event_name', x.event_title, 'last_purchase_at', NULL,
    'email_marketing_ok', v_campaign.channel = 'email',
    'sms_marketing_ok', v_campaign.channel = 'sms',
    'receive_reason', x.receive_reason
  ) ORDER BY x.contact_key), '[]'::jsonb) INTO v_rows
  FROM ranked x WHERE x.verdict = 'send' AND x.address_rank = 1;

  RETURN jsonb_build_object('rows', v_rows, 'brand_id', v_campaign.brand_id, 'reach', jsonb_build_object(
    'total', jsonb_array_length(v_rows),
    'reachable_email', CASE WHEN v_campaign.channel = 'email' THEN jsonb_array_length(v_rows) ELSE 0 END,
    'reachable_sms', CASE WHEN v_campaign.channel = 'sms' THEN jsonb_array_length(v_rows) ELSE 0 END));
END;
$fn$;

ALTER FUNCTION private.issue_4962_extended_default_on() OWNER TO postgres;
ALTER FUNCTION private.issue_4962_reach_allowed(uuid) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_eligible(uuid[]) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_brand_attendance(uuid) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_brand_attendee_accounts(uuid, uuid[]) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_attendee_brands(uuid[]) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_owned_contacts(uuid[], text[], text[]) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_contact_brands(text[], text[]) OWNER TO postgres;
ALTER FUNCTION private.issue_4962_extended_links(uuid, uuid[]) OWNER TO postgres;
ALTER FUNCTION public.issue_4962_circle_reasons(uuid, uuid[]) OWNER TO postgres;
ALTER FUNCTION public.issue_4962_attendance_source_change() OWNER TO postgres;
ALTER FUNCTION public.issue_4962_campaign_push_reason(uuid, uuid, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_extended_default_on(), private.issue_4962_reach_allowed(uuid),
  private.issue_4962_eligible(uuid[]), private.issue_4962_brand_attendance(uuid),
  private.issue_4962_brand_attendee_accounts(uuid, uuid[]), private.issue_4962_attendee_brands(uuid[]),
  private.issue_4962_extended_links(uuid, uuid[]),
  private.issue_4962_owned_contacts(uuid[], text[], text[]), private.issue_4962_contact_brands(text[], text[])
  FROM PUBLIC, anon, authenticated;

DO $catalog$
DECLARE v_fn regprocedure;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.issue_1777_resolve_brand_circle_members(uuid,text,uuid[])'::regprocedure,
    'public.issue_1777_impacted_brands(uuid[],uuid[],uuid[])'::regprocedure,
    'public.issue_4962_circle_reasons(uuid,uuid[])'::regprocedure,
    'public.issue_4962_campaign_push_reason(uuid,uuid,text,boolean)'::regprocedure,
    'private.issue_4962_extended_links(uuid,uuid[])'::regprocedure,
    'private.issue_4962_brand_attendee_accounts(uuid,uuid[])'::regprocedure,
    'private.issue_4962_owned_contacts(uuid[],text[],text[])'::regprocedure,
    'private.issue_4962_contact_brands(text[],text[])'::regprocedure
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn AND prosecdef AND pg_get_userbyid(proowner) = 'postgres') THEN
      RAISE EXCEPTION 'issue_4962_function_security:%', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'issue_4962_function_grant:%', v_fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE NOT t.tgisinternal AND p.proname = 'issue_1777_after_source_change' AND (t.tgtype & 2) = 0) <> 13 THEN
    RAISE EXCEPTION 'issue_4962_source_trigger_count_changed';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE NOT t.tgisinternal AND p.proname = 'issue_4962_attendance_source_change') <> 9 THEN
    RAISE EXCEPTION 'issue_4962_attendance_trigger_count';
  END IF;
END;
$catalog$;

COMMIT;
