-- #4962 — one owner for "who a Blast to Followers reaches", an honest consent
-- line on the Blast list, and followers who never finished Explorer sign-up.
--
-- Seth's decisions on #4962 (19 Dec 2026, options 1A, 2A, 3A):
--   A. The People page and the Blast picker count followers the way the send
--      does. private.issue_4962_followers_reach is the one count: distinct
--      people in issue_4273_combined_identities(brand, ["followers"]), the set
--      a Blast to Followers seals, and how many of them are in the Book.
--      biz_marketing_combined_audience_summary_v1.followersTotal and the new
--      biz_brand_followers_reach_v1 both read it. Both are NULL while the
--      follower snapshot is refreshing (the picker and the People page show
--      their refreshing state then, never a number the send would not match).
--      Seth (19 Dec 2026): the count leaves out followers the send refuses on
--      every method the brand can use (see private.issue_4962_followers_reach
--      for what counts as a method someone could get).
--   B. issue_4273_decided_people gains consent_reason per method:
--      'ok' | 'withheld' | 'no_contact' | 'unsubscribed', read from the same
--      verdict the send uses. The event roster carries it (emailReason,
--      smsReason) and the new brand roster (biz_marketing_brand_roster_v1)
--      replaces the client-side consent math behind the brand Blasts list.
--      The brand roster reads private.issue_4962_buyer_reasons, the same rule
--      as decided_people for buyers written as one set-based pass (per-row
--      send verdicts timed out on large brands); a pg17 suite asserts the two
--      agree on every case.
--   C. Following a brand no longer needs a finished Explorer sign-up:
--      has_completed_onboarding leaves private.issue_4962_eligible (so the
--      #1777 follower and extended rings). The in-Book follower branch of
--      issue_4273_combined_identities used to copy a weaker version of that
--      rule (profile fields only, so a banned or auth-deleted Book follower was
--      counted and emailed); it now calls private.issue_4962_eligible itself.
--      The rule is one rule: active, not banned, not deleted (auth or
--      Explorer), not private, a clean name of 1-120 characters.
--      Email and SMS still need a verified address
--      (issue_1778_circle_authorized_contact); push still needs a device
--      (issue_3682_campaign_push_reason / the push worklist, 'no_device').
--
-- Every body below is the latest definition on main (including the #4764
-- in-place patches) with only the changes named here.
--
-- Invariants (declared in the pg17 test):
--   I-4962-FOLLOWERS-REACH-ONE-OWNER, I-4962-BLAST-LIST-CONSENT-REASON.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('public.issue_4273_combined_identities(uuid,jsonb)') IS NULL
     OR to_regprocedure('public.issue_4273_decided_people(uuid,uuid,jsonb,text)') IS NULL
     OR to_regprocedure('public.biz_marketing_combined_audience_summary_v1(uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.biz_marketing_event_roster_v1(uuid,uuid,uuid)') IS NULL
     OR to_regprocedure('public.issue_3682_countable_followers(uuid[])') IS NULL
     OR to_regprocedure('public.issue_4764_invitee_blast_allows(uuid,uuid,text)') IS NULL
     OR to_regprocedure('private.issue_4962_eligible(uuid[])') IS NULL THEN
    RAISE EXCEPTION 'issue_4962_followers_reach_prerequisite_missing';
  END IF;
END;
$preflight$;

-- ── C: who may appear at all, without the finished-sign-up rule ────────────
CREATE OR REPLACE FUNCTION private.issue_4962_eligible(p_ids uuid[])
RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
  SELECT x.id, left(x.clean_name, 120), x.avatar_url
  FROM (
    SELECT p.id, p.avatar_url, auth_identity.j,
      p.active, p.explorer_deleted_at, p.visibility_mode,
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
    AND x.visibility_mode IS NOT NULL AND x.visibility_mode <> 'private'
    AND length(x.clean_name) BETWEEN 1 AND 120
    AND x.clean_name !~ '[[:cntrl:]]'
$fn$;

-- ── C: the in-Book follower branch follows the same rule ────────────────────
CREATE OR REPLACE FUNCTION public.issue_4273_combined_identities(p_brand_id uuid, p_sources jsonb)
 RETURNS TABLE(person_key text, node text, source_key text, subject text, brand_person_id uuid, user_id uuid, ring text, buyer_key text, buyer_email text, buyer_phone text, display_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
-- #4764 C6 invitees identities

WITH RECURSIVE keys AS MATERIALIZED (
  SELECT k FROM jsonb_array_elements_text(p_sources) k
), follower_scope AS MATERIALIZED (
  SELECT s.generation_id FROM public.issue_1777_brand_reach_scope_status(p_brand_id, 'follower') s
   WHERE EXISTS (SELECT 1 FROM keys WHERE k = 'followers') AND s.scope_state = 'ready'
), extended_scope AS MATERIALIZED (
  SELECT s.generation_id FROM public.issue_1777_brand_reach_scope_status(p_brand_id, 'extended') s
   WHERE EXISTS (SELECT 1 FROM keys WHERE k = 'extended') AND s.scope_state = 'ready'
), brand_orders AS MATERIALIZED (
  SELECT o.id, o.event_id, lower(btrim(o.buyer_email)) AS email, btrim(o.buyer_phone_e164) AS phone,
    o.buyer_name, o.buyer_user_id, o.created_at
    FROM public.orders o JOIN public.events e ON e.id = o.event_id
   WHERE EXISTS (SELECT 1 FROM keys WHERE k = 'brand_buyers' OR k LIKE 'event:%')
     AND e.brand_id = p_brand_id AND o.payment_status IN ('paid', 'partial_refund')
     AND btrim(COALESCE(o.buyer_email, '')) <> ''
), buyer_phone AS MATERIALIZED (
  -- A buyer's phone is the newest usable one on any of their orders with this
  -- brand, whichever list brought them in. Send accepts exactly what this sealed.
  SELECT DISTINCT ON (o.email) o.email, o.phone FROM brand_orders o
   WHERE o.phone ~ '^\+[1-9][0-9]{6,14}$'
   ORDER BY o.email, o.created_at DESC, o.id
), buyer_account AS MATERIALIZED (
  SELECT DISTINCT ON (o.email) o.email, o.buyer_user_id AS user_id FROM brand_orders o
   WHERE o.buyer_user_id IS NOT NULL
   ORDER BY o.email, o.created_at DESC, o.id
), buyer_orders AS MATERIALIZED (
  SELECT 'brand_buyers'::text AS source_key, o.email, o.buyer_name, o.created_at, o.id FROM brand_orders o
   WHERE EXISTS (SELECT 1 FROM keys WHERE k = 'brand_buyers')
  UNION ALL
  SELECT 'event:' || o.event_id::text, o.email, o.buyer_name, o.created_at, o.id FROM brand_orders o
   WHERE ('event:' || o.event_id::text) IN (SELECT k FROM keys)
), rsvp_people AS MATERIALIZED (
  -- #4596: the event's going + approved RSVP guests, as the Book people their
  -- RSVP is linked to (live link, active person, this brand's event). Their
  -- contacts and consent come from the Book, never from event_rsvps itself.
  SELECT DISTINCT 'event:' || r.event_id::text AS source_key, bp.id, bp.linked_user_id, bp.display_name
    FROM public.event_rsvps r
    JOIN public.events e ON e.id = r.event_id AND e.brand_id = p_brand_id
    JOIN public.brand_person_source_links l
      ON l.source_kind = 'event_rsvp' AND l.source_id = r.id
     AND l.brand_id = p_brand_id AND l.detached_at IS NULL
    JOIN public.brand_people bp ON bp.id = l.brand_person_id AND bp.brand_id = p_brand_id
   WHERE ('event:' || r.event_id::text) IN (SELECT k FROM keys)
     AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
     AND bp.record_status = 'active' AND bp.deleted_at IS NULL
  UNION
  -- #4764 C6: an invitees:<event> source holds the event's active invitees.
  SELECT 'invitees:' || i.event_id::text, bp.id, bp.linked_user_id, bp.display_name
    FROM public.brand_offering_invites i
    JOIN public.events e ON e.id = i.event_id AND e.brand_id = p_brand_id
    JOIN public.brand_people bp ON bp.id = i.brand_person_id AND bp.brand_id = p_brand_id
   WHERE ('invitees:' || i.event_id::text) IN (SELECT k FROM keys)
     AND i.brand_id = p_brand_id AND i.status = 'active' AND i.superseded_by_invite_id IS NULL
     AND bp.record_status = 'active' AND bp.deleted_at IS NULL
), raw AS MATERIALIZED (
  SELECT 'book:' || bp.id::text AS node, 'book'::text AS source_key, 'book'::text AS subject,
    bp.id AS brand_person_id, bp.linked_user_id AS user_id, NULL::text AS ring, NULL::text AS buyer_key,
    NULL::text AS buyer_email, NULL::text AS buyer_phone, bp.display_name
    FROM public.brand_people bp
   WHERE EXISTS (SELECT 1 FROM keys WHERE k = 'book')
     AND bp.brand_id = p_brand_id AND bp.record_status = 'active' AND bp.deleted_at IS NULL
  UNION ALL
  SELECT 'book:' || bp.id::text, 'group:' || gm.audience_id::text, 'book', bp.id, bp.linked_user_id,
    NULL, NULL, NULL, NULL, bp.display_name
    FROM public.marketing_manual_group_memberships gm
    JOIN public.brand_people bp ON bp.id = gm.brand_person_id AND bp.brand_id = gm.brand_id
   WHERE ('group:' || gm.audience_id::text) IN (SELECT k FROM keys)
     AND gm.brand_id = p_brand_id AND gm.state = 'active'
     AND bp.record_status = 'active' AND bp.deleted_at IS NULL
  UNION ALL
  -- Followers outside the Book, from the same ready snapshot the circle lane reads.
  SELECT 'user:' || rm.user_id::text, 'followers', 'circle', NULL, rm.user_id, 'follower',
    NULL, NULL, NULL, rm.display_name
    FROM follower_scope s JOIN public.brand_reach_members rm
      ON rm.brand_id = p_brand_id AND rm.ring = 'follower' AND rm.generation_id = s.generation_id
  UNION ALL
  -- Followers who are also in the Book. The reach snapshot leaves them out, which
  -- is why the picker used to say "No followers yet"; ticking Followers still
  -- means them. #4962: the same eligibility rule as the snapshot, by calling it
  -- (private.issue_4962_eligible: active, not banned, not deleted, not private,
  -- a clean name), never a copy of it.
  SELECT 'user:' || e.user_id::text, 'followers', 'circle', NULL, e.user_id, 'follower',
    NULL, NULL, NULL, e.display_name
    FROM private.issue_4962_eligible(ARRAY(
      SELECT bf.user_id FROM public.brand_follows bf
       WHERE bf.brand_id = p_brand_id AND EXISTS (SELECT 1 FROM follower_scope))) e
   WHERE EXISTS (SELECT 1 FROM public.brand_people bp
                  WHERE bp.brand_id = p_brand_id AND bp.linked_user_id = e.user_id
                    AND bp.record_status = 'active' AND bp.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.brand_circle_exits bx
                      WHERE bx.brand_id = p_brand_id AND bx.user_id = e.user_id
                        AND bx.visibility_exited_at IS NOT NULL)
  UNION ALL
  SELECT 'user:' || rm.user_id::text, 'extended', 'circle', NULL, rm.user_id, 'extended',
    NULL, NULL, NULL, rm.display_name
    FROM extended_scope s JOIN public.brand_reach_members rm
      ON rm.brand_id = p_brand_id AND rm.ring = 'extended' AND rm.generation_id = s.generation_id
  UNION ALL
  -- #4596: RSVP guests of an event source are Book nodes under that event key.
  SELECT 'book:' || rp.id::text, rp.source_key, 'book', rp.id, rp.linked_user_id,
    NULL, NULL, NULL, NULL, rp.display_name
    FROM rsvp_people rp
  UNION ALL
  SELECT b.* FROM (
    SELECT DISTINCT ON (o.source_key, o.email)
      'buyer:' || encode(extensions.digest(convert_to(o.email, 'UTF8'), 'sha256'), 'hex') AS node,
      o.source_key, 'buyer'::text AS subject, NULL::uuid AS brand_person_id, ba.user_id, NULL::text AS ring,
      encode(extensions.digest(convert_to(o.email, 'UTF8'), 'sha256'), 'hex') AS buyer_key,
      o.email AS buyer_email, bp.phone AS buyer_phone, o.buyer_name AS display_name
      FROM buyer_orders o
      LEFT JOIN buyer_phone bp ON bp.email = o.email
      LEFT JOIN buyer_account ba ON ba.email = o.email
     ORDER BY o.source_key, o.email, o.created_at DESC, o.id
  ) b
), nodes AS MATERIALIZED (
  SELECT DISTINCT r.node, r.brand_person_id, r.user_id, r.buyer_email, r.buyer_phone FROM raw r
), node_keys AS MATERIALIZED (
  SELECT n.node, 'u:' || n.user_id::text AS key FROM nodes n WHERE n.user_id IS NOT NULL
  UNION
  SELECT n.node, 'e:' || n.buyer_email FROM nodes n WHERE n.buyer_email IS NOT NULL
  UNION
  SELECT n.node, 'p:' || n.buyer_phone FROM nodes n
   WHERE n.buyer_phone IS NOT NULL AND btrim(n.buyer_phone) <> ''
  UNION
  SELECT n.node, CASE m.channel WHEN 'email' THEN 'e:' || lower(m.normalized_value) ELSE 'p:' || m.normalized_value END
    FROM nodes n JOIN public.brand_person_contact_methods m
      ON m.brand_person_id = n.brand_person_id AND m.brand_id = p_brand_id
   WHERE m.record_state = 'active' AND m.channel IN ('email', 'phone')
), key_roots AS MATERIALIZED (
  -- An account always joins. A contact joins only when an order is involved: two
  -- Book rows the host keeps apart stay two people, even on one family phone.
  SELECT nk.key, min(nk.node) AS root FROM node_keys nk
   GROUP BY nk.key
  HAVING nk.key LIKE 'u:%' OR bool_or(nk.node NOT LIKE 'book:%')
), edges AS MATERIALIZED (
  SELECT DISTINCT nk.node AS a, kr.root AS b FROM node_keys nk JOIN key_roots kr USING (key) WHERE nk.node <> kr.root
  UNION
  SELECT DISTINCT kr.root, nk.node FROM node_keys nk JOIN key_roots kr USING (key) WHERE nk.node <> kr.root
), walk(root, node) AS (
  SELECT n.node, n.node FROM nodes n
  UNION
  SELECT w.root, e.b FROM walk w JOIN edges e ON e.a = w.node
), components AS MATERIALIZED (
  SELECT w.node, min(w.root) AS person_key FROM walk w GROUP BY w.node
)
SELECT c.person_key, r.node, r.source_key, r.subject, r.brand_person_id, r.user_id, r.ring,
  r.buyer_key, r.buyer_email, r.buyer_phone, r.display_name
FROM raw r JOIN components c ON c.node = r.node$function$;

-- ── A: the one follower count ───────────────────────────────────────────────
-- reachable: the people a Blast to Followers seals and can reach on at least
-- one method the brand can use. A method counts when the send would deliver
-- it: email or SMS allowed by the send's own decision (and switched on for
-- followers), or push allowed with a device the app has reported. Followers the
-- send refuses on every method (blocked, unsubscribed from everything, no usable
-- email or phone and no device) are left out. in_book: how many of the counted
-- are also in the Book. Both NULL while the follower snapshot is not ready.
-- Push for followers, for the whole set: issue_3682_campaign_push_reason
-- (reason 'follower') = 'allowed' for a follower the sender has not blocked,
-- as the push quote decides it (pinned equal by the implementor pg17 suite).
-- has_device: the app reported itself (brand_form_push_capable) in the last 45
-- days. The push provider holds the real device list; this is the only device
-- record in the database, so a follower whose app never reported is not
-- counted as reachable by push.
CREATE OR REPLACE FUNCTION private.issue_4962_follower_pushable(p_brand_id uuid, p_actor_id uuid)
RETURNS TABLE(user_id uuid, has_device boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT bf.user_id,
    EXISTS (SELECT 1 FROM public.brand_form_push_capable d
             WHERE d.user_id = bf.user_id AND d.last_seen_at > now() - interval '45 days')
    FROM public.brand_follows bf
   WHERE bf.brand_id = p_brand_id
     AND (bf.muted_until IS NULL OR bf.muted_until <= now())
     AND EXISTS (SELECT 1 FROM public.notification_categories n WHERE n.key = 'brand_campaign_push'
                  AND n.active IS TRUE AND 'push' = ANY(n.default_channels))
     AND NOT EXISTS (SELECT 1 FROM public.notification_channel_prefs np
                      WHERE np.user_id = bf.user_id AND np.category_key = 'brand_campaign_push'
                        AND np.channel = 'push' AND np.enabled = false)
     AND NOT EXISTS (SELECT 1 FROM public.brand_follow_channel_prefs fp
                      WHERE fp.user_id = bf.user_id AND fp.brand_id = p_brand_id
                        AND fp.channel = 'push' AND fp.enabled IS NOT TRUE)
     AND NOT EXISTS (SELECT 1 FROM public.brand_circle_exits x
                      WHERE x.brand_id = p_brand_id AND x.user_id = bf.user_id
                        AND (x.visibility_exited_at IS NOT NULL OR x.delivery_exited_at IS NOT NULL))
     AND NOT EXISTS (SELECT 1 FROM public.blocked_users bu
                      WHERE (bu.blocker_id = p_actor_id AND bu.blocked_id = bf.user_id)
                         OR (bu.blocker_id = bf.user_id AND bu.blocked_id = p_actor_id))
$fn$;
ALTER FUNCTION private.issue_4962_follower_pushable(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_follower_pushable(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.issue_4962_followers_reach(p_brand_id uuid)
RETURNS TABLE(reachable integer, in_book integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_owner uuid; v_email_on boolean; v_sms_on boolean; v_push_on boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.issue_1777_brand_reach_scope_status(p_brand_id, 'follower') s
                  WHERE s.scope_state = 'ready') THEN
    RETURN QUERY SELECT NULL::integer, NULL::integer;
    RETURN;
  END IF;
  SELECT b.account_id INTO v_owner FROM public.brands b WHERE b.id = p_brand_id;
  -- The methods a Blast to Followers can use for this brand right now: the
  -- same switches the combined send and the push lane check.
  v_email_on := public.issue_1995_flags_enabled() AND public.issue_1778_ring_channel_enabled('brand_followers', 'email');
  v_sms_on := public.issue_1995_flags_enabled() AND public.issue_1778_ring_channel_enabled('brand_followers', 'sms');
  v_push_on := COALESCE((SELECT count(*) = 1 AND bool_and(f.is_enabled) FROM public.feature_flags f
                          WHERE f.flag_key = 'brand_circle_followers_v1'), false);
  RETURN QUERY
  WITH decided AS MATERIALIZED (
    -- Every follower a Blast to Followers seals, with the send's own decision
    -- per method, judged from the brand owner (private.issue_4962_send_reasons,
    -- pinned equal to issue_4273_decided_people by the implementor pg17 suite).
    -- Before the one-row-per-address step, so a follower sharing an address
    -- still counts. A follower blocked with the sender has no row: refused on
    -- every method.
    SELECT r.user_id, r.channel, r.allowed
      FROM private.issue_4962_send_reasons(p_brand_id, v_owner, 'followers') r
     WHERE r.user_id IS NOT NULL
  ), pushable AS MATERIALIZED (
    SELECT pu.user_id FROM private.issue_4962_follower_pushable(p_brand_id, v_owner) pu
     WHERE v_push_on AND pu.has_device
  ), counted AS MATERIALIZED (
    -- #4962 (Seth, 19 Dec 2026): "get your Blasts" leaves out followers the
    -- send refuses on every method the brand can use.
    SELECT DISTINCT d.user_id FROM decided d
     WHERE (d.allowed AND ((d.channel = 'email' AND v_email_on) OR (d.channel = 'sms' AND v_sms_on)))
        OR d.user_id IN (SELECT p.user_id FROM pushable p)
  )
  SELECT count(*)::integer,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM public.brand_people bp
       WHERE bp.brand_id = p_brand_id AND bp.linked_user_id = c.user_id
         AND bp.record_status = 'active' AND bp.deleted_at IS NULL))::integer
    FROM counted c;
END;
$fn$;
ALTER FUNCTION private.issue_4962_followers_reach(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_followers_reach(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.biz_marketing_combined_audience_summary_v1(p_actor_id uuid, p_brand_id uuid, p_sources jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_sources jsonb; v_totals jsonb; v_followers integer; v_also integer;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor_id
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, p_actor_id), -1) < public.biz_role_rank('marketing_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_sources) = 'array' AND jsonb_array_length(p_sources) = 0 THEN
    v_totals := jsonb_build_object('peopleCount', 0, 'sources', '[]'::jsonb);
  ELSE
    v_sources := public.issue_4273_normalize_sources(p_brand_id, p_sources);
    PERFORM public.issue_4273_assert_sources_allowed(p_actor_id, p_brand_id, v_sources);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_sources) k WHERE k IN ('followers', 'extended'))
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(v_sources) k
         CROSS JOIN LATERAL public.issue_1777_brand_reach_scope_status(
           p_brand_id, CASE k WHEN 'followers' THEN 'follower' ELSE 'extended' END) s
          WHERE k IN ('followers', 'extended') AND s.scope_state IS DISTINCT FROM 'ready') THEN
      RAISE EXCEPTION 'circle_blast_snapshot_stale' USING ERRCODE = 'PT409';
    END IF;
    v_totals := public.issue_4273_source_totals(p_brand_id, v_sources);
  END IF;
  -- #4962: the Followers row's count is the people a Blast to Followers
  -- reaches (one owner: private.issue_4962_followers_reach).
  SELECT f.reachable, f.in_book INTO v_followers, v_also
    FROM private.issue_4962_followers_reach(p_brand_id) f;
  RETURN v_totals || jsonb_build_object('followersTotal', v_followers, 'followersAlsoInBook', v_also);
END;
$function$;

-- The People page's Followers block: everyone who follows (the same total as
-- biz_brand_follower_summary_v1), how many a Blast reaches, and how many of
-- those are already in the Book. Same guard as the audience summary.
CREATE OR REPLACE FUNCTION public.biz_brand_followers_reach_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE v_actor uuid := auth.uid(); v_followers bigint; v_reach record;
BEGIN
  IF v_actor IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = p_brand_id AND b.deleted_at IS NULL)
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, v_actor), -1) < public.biz_role_rank('marketing_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_followers FROM public.issue_3682_countable_followers(ARRAY[p_brand_id]);
  SELECT f.reachable, f.in_book INTO v_reach FROM private.issue_4962_followers_reach(p_brand_id) f;
  RETURN jsonb_build_object('followers', v_followers, 'reachable', v_reach.reachable, 'in_book', v_reach.in_book);
END;
$fn$;
ALTER FUNCTION public.biz_brand_followers_reach_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.biz_brand_followers_reach_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_brand_followers_reach_v1(uuid) TO authenticated, service_role;

-- ── B: the send verdict says why, per method ────────────────────────────────
-- A new output column needs a drop; every caller is plpgsql or a
-- non-atomic SQL body, so nothing depends on the old row type.
DROP FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text);
CREATE FUNCTION public.issue_4273_decided_people(p_actor_id uuid, p_brand_id uuid, p_sources jsonb, p_channel text)
 RETURNS TABLE(person_key text, subject text, brand_person_id uuid, user_id uuid, ring text, buyer_key text, contact_method_id uuid, normalized_contact text, allowed boolean, reason text, consent_reason text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- #4764 C6 invitee consent

  WITH identities AS MATERIALIZED (
    SELECT DISTINCT ON (i.node) i.* FROM public.issue_4273_combined_identities(p_brand_id, p_sources) i
     ORDER BY i.node, i.source_key
  ), decided AS MATERIALIZED (
    SELECT i.person_key, i.node, i.subject, i.brand_person_id, i.user_id, i.ring, i.buyer_key, i.buyer_email,
      d.contact_method_id, d.normalized_contact, d.reason AS raw_reason,
      public.issue_4273_follow_gate_ok(i.user_id, p_brand_id, p_channel) AS follow_ok,
      COALESCE(d.allowed, false) AS contact_ok,
      CASE WHEN i.subject = 'book' THEN 0 WHEN i.subject = 'circle' THEN 1 ELSE 2 END AS subject_rank,
      i.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.blocked_users bu WHERE
        (bu.blocker_id = p_actor_id AND bu.blocked_id = i.user_id) OR
        (bu.blocker_id = i.user_id AND bu.blocked_id = p_actor_id)) AS blocked
    FROM identities i
    LEFT JOIN LATERAL (
      SELECT a.contact_method_id, a.normalized_contact, a.allowed, a.reason
        FROM public.biz_brand_person_authorized_contact_v2(p_brand_id, i.brand_person_id, p_channel,
          CASE WHEN public.issue_4764_invitee_blast_allows(p_brand_id, i.brand_person_id, i.source_key)
               THEN 'offering_invitation' ELSE 'marketing_blast' END) a
       WHERE i.subject = 'book'
      UNION ALL
      SELECT NULL::uuid, c.normalized_contact, c.allowed, c.reason
        FROM public.issue_1778_circle_authorized_contact(p_brand_id, i.user_id, p_channel) c
       WHERE i.subject = 'circle'
      UNION ALL
      SELECT NULL::uuid, b.normalized_contact, b.allowed, b.reason
        FROM public.issue_4273_buyer_contact_decision(p_brand_id, i.buyer_email, i.buyer_phone, p_channel) b
       WHERE i.subject = 'buyer'
    ) d ON true
  ), marked AS MATERIALIZED (
    SELECT d.*,
      (d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok AS denied,
      bool_or((d.normalized_contact IS NOT NULL AND NOT d.contact_ok)
        OR d.raw_reason = 'consent_missing' OR NOT d.follow_ok) OVER w AS person_denied,
      bool_or(d.blocked) OVER w AS person_blocked,
      count(*) FILTER (WHERE d.subject = 'book' AND d.normalized_contact IS NOT NULL) OVER w AS book_contacts,
      row_number() OVER (PARTITION BY d.person_key ORDER BY
        (d.normalized_contact IS NOT NULL AND ((NOT d.contact_ok) OR NOT d.follow_ok)) DESC,
        (d.normalized_contact IS NOT NULL) DESC, d.subject_rank, d.node) AS rn
    FROM decided d
    WINDOW w AS (PARTITION BY d.person_key)
  ), recipients AS MATERIALIZED (
    SELECT m.*, NOT m.person_denied AND m.contact_ok AND m.normalized_contact IS NOT NULL AS pre_allowed
      FROM marked m
     WHERE NOT m.person_blocked
       AND (CASE WHEN m.person_denied OR m.book_contacts = 0 THEN m.rn = 1
                 ELSE m.subject = 'book' AND m.normalized_contact IS NOT NULL END)
  ), verdicts AS MATERIALIZED (
    -- #4273 (Seth, 2026-11-06: honest counts over hiding contact-match
    -- refusals): the send's own verdict, with the send's own arguments, for
    -- every recipient the quote would price. Refused reads as an ordinary
    -- suppression; no reason says a contact matched.
    SELECT r.*,
      r.pre_allowed AND public.issue_4273_send_verdict(
        p_actor_id, p_brand_id, p_channel, r.normalized_contact,
        CASE WHEN r.subject = 'book' THEN r.brand_person_id END,
        r.user_id,
        CASE WHEN r.subject = 'buyer' THEN r.buyer_email END) = 'send'
        AS final_allowed
      FROM recipients r
  )
  SELECT DISTINCT ON (
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END)
    r.person_key, r.subject, r.brand_person_id, r.user_id, r.ring, r.buyer_key,
    CASE WHEN r.normalized_contact IS NULL THEN NULL ELSE r.contact_method_id END,
    r.normalized_contact, r.final_allowed,
    CASE
      WHEN r.normalized_contact IS NULL THEN 'channel_unavailable'
      WHEN r.final_allowed THEN 'allowed'
      WHEN r.raw_reason IN ('suppressed', 'can_send_denied', 'delivery_denied') THEN r.raw_reason
      ELSE 'suppressed'
    END,
    -- #4962: why this person can or cannot get this method, for the Blast list.
    CASE
      WHEN r.final_allowed THEN 'ok'
      WHEN r.normalized_contact IS NULL AND r.raw_reason = 'consent_missing' THEN 'withheld'
      WHEN r.normalized_contact IS NULL THEN 'no_contact'
      WHEN EXISTS (SELECT 1 FROM public.brand_person_contact_methods m
                    WHERE m.brand_id = p_brand_id AND m.record_state = 'active'
                      AND m.channel = CASE p_channel WHEN 'sms' THEN 'phone' ELSE 'email' END
                      AND m.marketing_consent_state = 'withheld'
                      AND (m.brand_person_id = r.brand_person_id
                           OR m.normalized_value = r.normalized_contact)) THEN 'withheld'
      ELSE 'unsubscribed'
    END
  FROM verdicts r
  ORDER BY
    CASE WHEN r.normalized_contact IS NOT NULL
         THEN 'a:' || lower(r.normalized_contact) ELSE 'n:' || r.node END,
    r.final_allowed, r.subject_rank, r.node
$function$;
ALTER FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) TO service_role;
COMMENT ON FUNCTION public.issue_4273_decided_people(uuid, uuid, jsonb, text) IS
  '#4273: one row per recipient for one email or SMS method. Every recipient the quote would price is judged by issue_4273_send_verdict with the send''s own arguments, so the quote never prices a text the send will refuse; a refusal reads as suppressed with no reason (Seth, 2026-11-06: honest counts over hiding contact-match refusals). #4962: consent_reason says ok, withheld (said no to marketing), no_contact or unsubscribed, for the Blast list.';

-- Event roster: the 20290109004828 body plus emailReason / smsReason, judged
-- from the brand owner (the same for every team member, like the brand roster).
CREATE OR REPLACE FUNCTION public.biz_marketing_event_roster_v1(p_actor_id uuid, p_brand_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_sources jsonb; v_title text; v_rows jsonb; v_owner uuid;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor_id
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, p_actor_id), -1) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT e.title INTO v_title FROM public.events e
   WHERE e.id = p_event_id AND e.brand_id = p_brand_id AND e.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'book_blast_audience_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_sources := jsonb_build_array('event:' || p_event_id::text);
  -- #4962: every team member sees the same lines, judged from the brand owner's
  -- side (as the brand roster is), never the viewer's own blocks.
  SELECT b.account_id INTO v_owner FROM public.brands b WHERE b.id = p_brand_id;

  WITH ids AS MATERIALIZED (
    SELECT i.* FROM public.issue_4273_combined_identities(p_brand_id, v_sources) i
  ), email AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok,
      bool_or(NOT d.allowed AND d.normalized_contact IS NOT NULL) AS refused,
      CASE WHEN bool_or(d.consent_reason = 'ok') THEN 'ok'
        WHEN bool_or(d.consent_reason = 'withheld') THEN 'withheld'
        WHEN bool_or(d.consent_reason = 'unsubscribed') THEN 'unsubscribed'
        ELSE 'no_contact' END AS reason
      FROM public.issue_4273_decided_people(v_owner, p_brand_id, v_sources, 'email') d
     GROUP BY d.person_key
  ), sms AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok,
      CASE WHEN bool_or(d.consent_reason = 'ok') THEN 'ok'
        WHEN bool_or(d.consent_reason = 'withheld') THEN 'withheld'
        WHEN bool_or(d.consent_reason = 'unsubscribed') THEN 'unsubscribed'
        ELSE 'no_contact' END AS reason
      FROM public.issue_4273_decided_people(v_owner, p_brand_id, v_sources, 'sms') d
     GROUP BY d.person_key
  ), people AS MATERIALIZED (
    SELECT i.person_key,
      bool_or(i.subject = 'buyer') AS is_buyer,
      bool_or(i.subject = 'book') AS is_guest,
      (array_agg(i.display_name ORDER BY (i.subject = 'book') DESC, i.node)
        FILTER (WHERE NULLIF(btrim(i.display_name), '') IS NOT NULL))[1] AS name,
      (array_agg(i.buyer_email ORDER BY i.node) FILTER (WHERE i.buyer_email IS NOT NULL))[1] AS buyer_email,
      (array_agg(i.brand_person_id ORDER BY i.node) FILTER (WHERE i.brand_person_id IS NOT NULL))[1] AS person_id
      FROM ids i GROUP BY i.person_key
  ), shaped AS (
    SELECT p.person_key AS key, COALESCE(p.name, 'Guest') AS name,
      CASE WHEN p.is_buyer AND p.is_guest THEN 'both' WHEN p.is_buyer THEN 'buyer' ELSE 'guest' END AS role,
      COALESCE(p.buyer_email,
        (SELECT m.normalized_value FROM public.brand_person_contact_methods m
          WHERE m.brand_person_id = p.person_id AND m.brand_id = p_brand_id
            AND m.record_state = 'active' AND m.channel = 'email'
          ORDER BY m.is_primary DESC, m.created_at LIMIT 1)) AS email,
      (SELECT m.normalized_value FROM public.brand_person_contact_methods m
        WHERE m.brand_person_id = p.person_id AND m.brand_id = p_brand_id
          AND m.record_state = 'active' AND m.channel = 'phone'
        ORDER BY m.is_primary DESC, m.created_at LIMIT 1) AS phone,
      o.order_count, o.total_spend_minor, o.currency, o.last_purchase_at,
      (SELECT max(r.created_at) FROM public.event_rsvps r
         JOIN public.brand_person_source_links l ON l.source_kind = 'event_rsvp' AND l.source_id = r.id
          AND l.brand_id = p_brand_id AND l.detached_at IS NULL
        WHERE r.event_id = p_event_id AND l.brand_person_id = p.person_id) AS rsvp_at,
      COALESCE(e.ok, false) AS email_ok, COALESCE(e.refused, false) AS email_refused,
      COALESCE(s.ok, false) AS sms_ok, e.reason AS email_reason, s.reason AS sms_reason
      FROM people p
      LEFT JOIN email e ON e.person_key = p.person_key
      LEFT JOIN sms s ON s.person_key = p.person_key
      LEFT JOIN LATERAL (
        SELECT count(*)::integer AS order_count, COALESCE(sum(x.total_cents), 0)::bigint AS total_spend_minor,
          (array_agg(x.currency ORDER BY x.created_at DESC))[1] AS currency,
          max(COALESCE(x.confirmed_at, x.created_at)) AS last_purchase_at
          FROM public.orders x
         WHERE p.is_buyer AND x.event_id = p_event_id AND x.payment_status IN ('paid', 'partial_refund')
           AND lower(btrim(x.buyer_email)) = p.buyer_email
      ) o ON true
    UNION ALL
    -- Going guests the Book cannot message yet (no live link to an active
    -- person). #4828: pending only when a real duplicate review is open, adding
    -- while the Book job still has work queued, otherwise outside the Book.
    SELECT 'rsvp:' || r.id::text, COALESCE(NULLIF(btrim(r.guest_name), ''), 'Guest'),
      CASE public.issue_4828_rsvp_book_state(p_brand_id, r.id)
        WHEN 'review' THEN 'pending' WHEN 'adding' THEN 'adding' ELSE 'outside' END,
      lower(btrim(r.guest_email)), NULL, NULL, NULL, NULL, NULL, r.created_at, false, false, false, NULL::text, NULL::text
      FROM public.event_rsvps r
     WHERE r.event_id = p_event_id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
       AND NOT EXISTS (
         SELECT 1 FROM public.brand_person_source_links l
           JOIN public.brand_people bp ON bp.id = l.brand_person_id
          WHERE l.source_kind = 'event_rsvp' AND l.source_id = r.id AND l.brand_id = p_brand_id
            AND l.detached_at IS NULL AND bp.brand_id = p_brand_id
            AND bp.record_status = 'active' AND bp.deleted_at IS NULL)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'key', x.key, 'name', x.name, 'role', x.role, 'email', x.email, 'phone', x.phone,
    'orderCount', CASE WHEN x.role IN ('buyer', 'both') THEN x.order_count END,
    'totalSpendMinor', CASE WHEN x.role IN ('buyer', 'both') THEN x.total_spend_minor END,
    'currency', CASE WHEN x.role IN ('buyer', 'both') THEN x.currency END,
    'lastAt', CASE WHEN x.role IN ('buyer', 'both') THEN x.last_purchase_at ELSE x.rsvp_at END,
    'emailOk', x.email_ok, 'emailRefused', x.email_refused, 'smsOk', x.sms_ok,
    'emailReason', x.email_reason, 'smsReason', x.sms_reason
  ) ORDER BY CASE WHEN x.role IN ('adding', 'pending', 'outside') THEN 1 ELSE 0 END, x.name, x.key), '[]'::jsonb)
    INTO v_rows
  FROM shaped x;
  RETURN jsonb_build_object('eventTitle', v_title, 'rows', v_rows);
END;
$function$;
REVOKE ALL ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) TO authenticated;

-- ── B: the brand Blast list's reasons, set-based ───────────────────────────
-- issue_4273_decided_people judges one recipient at a time through
-- issue_4273_send_verdict; on the largest brand's 1,153 buyers that is ~19 s a
-- method, over the 8 s authenticated timeout. This is the same rule for the
-- 'brand_buyers' source (subject 'buyer' only), written as one pass over sets:
-- buyer contacts, unsubscribes (global, brand, the sending account), channel
-- suppressions, notification preferences, brand follow mutes and channel
-- choices, blocks with the sender, accounts and Book people holding the same
-- address, and Book permissions that are withheld. Output rows equal
-- issue_4273_decided_people(p_actor_id, p_brand_id, '["brand_buyers"]', channel)
-- (person_key, normalized_contact, allowed, consent_reason) for both methods;
-- the implementor pg17 suite asserts that equality on every fixture case, so
-- decided_people stays the owner of the rule and this is its fast reader.
CREATE OR REPLACE FUNCTION private.issue_4962_send_reasons(p_brand_id uuid, p_actor_id uuid, p_source text)
RETURNS TABLE(person_key text, user_id uuid, channel text, normalized_contact text, allowed boolean,
  consent_reason text, kept boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_idents text;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('brand_buyers', 'followers') THEN
    RAISE EXCEPTION 'issue_4962_send_reasons_source' USING ERRCODE = '22023';
  END IF;
  -- verified_account_identifiers, for every account at once. GoTrue's
  -- identities table is read only where it exists (it does not in the CI image),
  -- exactly as verified_account_identifiers and issue_4273_accounts_holding do.
  v_idents := $i$
    SELECT v.user_id, 'phone'::text AS kind, v.phone_e164 AS value
      FROM public.verified_phone_identities v
     WHERE v.phone_e164 ~ '^\+[1-9][0-9]{1,14}$'
  $i$;
  IF to_regclass('auth.identities') IS NOT NULL THEN
    v_idents := v_idents || $i$
    UNION
    SELECT i.user_id, 'email', lower(btrim(i.identity_data->>'email'))
      FROM auth.identities i
     WHERE btrim(coalesce(i.identity_data->>'email', '')) <> ''
       AND (i.provider = 'email' OR lower(coalesce(i.identity_data->>'email_verified', '')) IN ('true', 't'))
    UNION
    SELECT i.user_id, 'phone', '+' || regexp_replace(coalesce(i.identity_data->>'phone', u.phone), '[^0-9]', '', 'g')
      FROM auth.identities i JOIN auth.users u ON u.id = i.user_id
     WHERE i.provider = 'phone'
       AND coalesce(i.identity_data->>'phone', u.phone) ~ '^[+]?[1-9][0-9]{1,14}$'
    $i$;
  END IF;

  RETURN QUERY EXECUTE format($q$
  WITH chans AS (
    SELECT c.ch, c.ch_method,
      EXISTS (SELECT 1 FROM public.notification_categories n WHERE n.key = 'marketing_blast'
               AND n.active IS TRUE AND c.ch = ANY(n.default_channels)) AS cat_ok
      FROM (VALUES ('email', 'email'), ('sms', 'phone')) c(ch, ch_method)
  ), brand AS MATERIALIZED (
    SELECT b.account_id FROM public.brands b WHERE b.id = $1
  ), ids AS MATERIALIZED (
    SELECT DISTINCT ON (i.node) i.person_key, i.node, i.subject, i.user_id, i.buyer_email, i.buyer_phone
      FROM public.issue_4273_combined_identities($1, jsonb_build_array($3)) i
     WHERE i.subject IN ('buyer', 'circle')
     ORDER BY i.node, i.source_key
  ), brand_orders AS MATERIALIZED (
    SELECT lower(btrim(o.buyer_email)) AS email, o.buyer_user_id,
      btrim(COALESCE(o.buyer_phone_e164, '')) AS phone,
      o.payment_status IN ('paid', 'partial_refund') AS paid
      FROM public.orders o JOIN public.events e ON e.id = o.event_id
     WHERE e.brand_id = $1 AND btrim(COALESCE(o.buyer_email, '')) <> ''
  ), idents AS NOT MATERIALIZED (%s
  ), unsub AS MATERIALIZED (
    -- issue_4273_address_denied / follow_channel_ok: an unsubscribe on the address.
    SELECT DISTINCT c.ch, CASE c.ch WHEN 'email' THEN lower(u.contact_email) ELSE u.contact_phone END AS v
      FROM public.marketing_unsubscribes u CROSS JOIN chans c
     WHERE u.channel IN (c.ch, 'all')
       AND CASE c.ch WHEN 'email' THEN u.contact_email ELSE u.contact_phone END IS NOT NULL
       AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $1)
            OR (u.scope = 'account' AND u.account_id = (SELECT b.account_id FROM brand b)))
  ), email_unsub AS MATERIALIZED (
    -- issue_4273_buyer_contact_decision: the buyer's email unsubscribed from this method.
    SELECT DISTINCT c.ch, lower(u.contact_email) AS e
      FROM public.marketing_unsubscribes u CROSS JOIN chans c
     WHERE u.channel IN (c.ch, 'all') AND u.contact_email IS NOT NULL
       AND (u.scope = 'global' OR (u.scope = 'brand' AND u.brand_id = $1))
  ), supp AS MATERIALIZED (
    SELECT DISTINCT s.channel AS ch, lower(s.contact) AS v
      FROM public.channel_suppressions s
     WHERE s.scope IN ('marketing', 'all') AND s.contact IS NOT NULL
  ), user_bad AS MATERIALIZED (
    -- can_send for an account: switched marketing off, or suppressed by account.
    SELECT s.channel AS ch, s.user_id AS uid FROM public.channel_suppressions s
     WHERE s.scope IN ('marketing', 'all') AND s.user_id IS NOT NULL
    UNION
    SELECT p.channel, p.user_id FROM public.notification_channel_prefs p
     WHERE p.category_key = 'marketing_blast' AND p.enabled = false
  ), addr_bad AS MATERIALIZED (
    SELECT u.ch, u.v FROM unsub u UNION SELECT s.ch, s.v FROM supp s
  ), known AS MATERIALIZED (
    SELECT i.node, i.user_id AS uid FROM ids i WHERE i.user_id IS NOT NULL
    UNION
    SELECT i.node, o.buyer_user_id FROM ids i JOIN brand_orders o ON o.email = i.buyer_email
     WHERE o.buyer_user_id IS NOT NULL
  ), known_idents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT k.uid FROM known k)
  ), circle_contact AS MATERIALIZED (
    -- issue_1778_circle_authorized_contact: an account's first verified address per method.
    SELECT d.user_id, d.kind, min(d.value) AS v FROM known_idents d GROUP BY d.user_id, d.kind
  ), exits AS MATERIALIZED (
    SELECT DISTINCT x.user_id FROM public.brand_circle_exits x
     WHERE x.brand_id = $1 AND (x.visibility_exited_at IS NOT NULL OR x.delivery_exited_at IS NOT NULL)
  ), rows0 AS MATERIALIZED (
    SELECT i.person_key, i.node, i.subject, i.user_id AS uid, i.buyer_email AS email, c.ch, c.ch_method, c.cat_ok,
      CASE WHEN i.subject = 'circle' THEN cc.v
        WHEN c.ch = 'email' THEN NULLIF(lower(btrim(i.buyer_email)), '')
        ELSE CASE WHEN btrim(COALESCE(i.buyer_phone, '')) ~ '^\+[1-9][0-9]{6,14}$' THEN btrim(i.buyer_phone) END
      END AS contact
      FROM ids i CROSS JOIN chans c
      LEFT JOIN circle_contact cc ON i.subject = 'circle' AND cc.user_id = i.user_id AND cc.kind = c.ch_method
  ), node_contacts AS MATERIALIZED (
    -- issue_4273_send_verdict's contact list for a buyer.
    SELECT DISTINCT x.node, x.cc, x.cv, lower(btrim(x.cv)) AS cv_folded, lower(x.cv) AS cv_lower FROM (
      SELECT i.node, 'email'::text AS cc, i.buyer_email AS cv FROM ids i WHERE i.buyer_email IS NOT NULL
      UNION ALL
      SELECT i.node, 'sms', o.phone FROM ids i JOIN brand_orders o ON o.email = i.buyer_email WHERE o.phone <> ''
      UNION ALL
      SELECT k.node, CASE d.kind WHEN 'phone' THEN 'sms' ELSE 'email' END, d.value
        FROM known k JOIN known_idents d ON d.user_id = k.uid WHERE d.kind IN ('phone', 'email')
    ) x WHERE x.cv IS NOT NULL
  ), holders AS MATERIALIZED (
    -- Who holds each contact: issue_4273_accounts_holding (verified email
    -- identities, verified phones) and Book people with that contact.
    SELECT 'email'::text AS cc, d.value AS v, d.user_id AS uid, true AS folded FROM idents d
     WHERE d.kind = 'email' AND d.value IN (SELECT nc.cv_folded FROM node_contacts nc WHERE nc.cc = 'email')
    UNION
    SELECT 'sms', v.phone_e164, v.user_id, false FROM public.verified_phone_identities v
     WHERE v.phone_e164 IN (SELECT nc.cv FROM node_contacts nc WHERE nc.cc = 'sms')
    UNION
    SELECT CASE m.channel WHEN 'phone' THEN 'sms' ELSE 'email' END, m.normalized_value, bp.linked_user_id, false
      FROM public.brand_person_contact_methods m
      JOIN public.brand_people bp ON bp.id = m.brand_person_id
     WHERE m.brand_id = $1 AND m.record_state = 'active' AND m.channel IN ('email', 'phone')
       AND bp.linked_user_id IS NOT NULL
       AND m.normalized_value IN (SELECT nc.cv FROM node_contacts nc)
  ), users AS MATERIALIZED (
    SELECT k.uid FROM known k UNION SELECT h.uid FROM holders h
  ), user_idents AS MATERIALIZED (
    SELECT DISTINCT d.user_id, d.kind, d.value FROM idents d WHERE d.user_id IN (SELECT u.uid FROM users u)
  ), first_ident AS MATERIALIZED (
    -- biz_brand_follow_channel_ok reads an account's first verified address per method.
    SELECT d.user_id, c.ch, CASE c.ch WHEN 'email' THEN lower(min(d.value)) ELSE min(d.value) END AS v
      FROM user_idents d JOIN chans c ON c.ch_method = d.kind
     GROUP BY d.user_id, c.ch
  ), fg_bad AS MATERIALIZED (
    -- issue_4273_follow_gate_ok is false: follows this brand, and muted, the
    -- method switched off, or its first verified address unsubscribed.
    SELECT bf.user_id AS uid, c.ch
      FROM public.brand_follows bf CROSS JOIN chans c
     WHERE bf.brand_id = $1 AND bf.user_id IN (SELECT u.uid FROM users u)
       AND ((bf.muted_until IS NOT NULL AND bf.muted_until > now())
         OR EXISTS (SELECT 1 FROM public.brand_follow_channel_prefs p
                     WHERE p.user_id = bf.user_id AND p.brand_id = $1 AND p.channel = c.ch
                       AND p.enabled IS NOT TRUE)
         OR EXISTS (SELECT 1 FROM first_ident fi JOIN unsub u ON u.ch = fi.ch AND u.v = fi.v
                     WHERE fi.user_id = bf.user_id AND fi.ch = c.ch))
  ), blocked AS MATERIALIZED (
    SELECT DISTINCT CASE WHEN b.blocker_id = $2 THEN b.blocked_id ELSE b.blocker_id END AS uid
      FROM public.blocked_users b WHERE b.blocker_id = $2 OR b.blocked_id = $2
  ), bad_order_phones AS MATERIALIZED (
    SELECT DISTINCT o.email, o.phone FROM brand_orders o
     WHERE o.paid AND o.phone <> ''
       AND EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = 'sms' AND a.v = lower(o.phone))
  ), decided AS MATERIALIZED (
    SELECT r.*,
      r.contact IS NOT NULL AND r.cat_ok
        AND NOT EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = r.ch AND a.v = lower(r.contact))
        AND CASE WHEN r.subject = 'circle' THEN
          -- issue_1778_circle_authorized_contact: left the circle, or can_send for the account.
          NOT EXISTS (SELECT 1 FROM exits x WHERE x.user_id = r.uid)
          AND NOT EXISTS (SELECT 1 FROM user_bad ub WHERE ub.uid = r.uid AND ub.ch = r.ch)
        ELSE
          -- issue_4273_buyer_contact_decision.
          NOT EXISTS (SELECT 1 FROM email_unsub eu WHERE eu.ch = r.ch AND eu.e = r.email)
          AND NOT (r.ch = 'sms' AND EXISTS (
            SELECT 1 FROM bad_order_phones bo WHERE bo.email = r.email AND bo.phone <> r.contact))
        END
        AS contact_ok,
      NOT EXISTS (SELECT 1 FROM fg_bad f WHERE f.uid = r.uid AND f.ch = r.ch) AS follow_ok,
      r.uid IS NOT NULL AND EXISTS (SELECT 1 FROM blocked b WHERE b.uid = r.uid) AS is_blocked
      FROM rows0 r
  ), marked AS MATERIALIZED (
    SELECT d.*,
      bool_or((d.contact IS NOT NULL AND NOT d.contact_ok) OR NOT d.follow_ok)
        OVER (PARTITION BY d.person_key, d.ch) AS person_denied,
      bool_or(d.is_blocked) OVER (PARTITION BY d.person_key, d.ch) AS person_blocked,
      row_number() OVER (PARTITION BY d.person_key, d.ch ORDER BY
        (d.contact IS NOT NULL AND ((NOT d.contact_ok) OR NOT d.follow_ok)) DESC,
        (d.contact IS NOT NULL) DESC, d.node) AS rn
      FROM decided d
  ), recipients AS MATERIALIZED (
    SELECT m.*, NOT m.person_denied AND m.contact_ok AND m.contact IS NOT NULL AS pre_allowed
      FROM marked m WHERE NOT m.person_blocked AND m.rn = 1
  ), matched AS MATERIALIZED (
    -- Accounts other than the buyer's own holding one of the buyer's contacts.
    SELECT x.node, x.ch, x.uid FROM (
      SELECT r.node, r.ch, h.uid
        FROM recipients r
        JOIN node_contacts nc ON nc.node = r.node
        JOIN holders h ON h.folded AND h.cc = nc.cc AND h.v = nc.cv_folded
       WHERE r.pre_allowed
      UNION
      SELECT r.node, r.ch, h.uid
        FROM recipients r
        JOIN node_contacts nc ON nc.node = r.node
        JOIN holders h ON NOT h.folded AND h.cc = nc.cc AND h.v = nc.cv
       WHERE r.pre_allowed
    ) x
     WHERE NOT EXISTS (SELECT 1 FROM known k WHERE k.node = x.node AND k.uid = x.uid)
  ), user_denied AS MATERIALIZED (
    -- A known account the send refuses on this method: blocked with the sender,
    -- its follow gate, or can_send (marketing off, suppressed).
    SELECT b.uid, c.ch FROM blocked b CROSS JOIN chans c
    UNION SELECT f.uid, f.ch FROM fg_bad f
    UNION SELECT ub.uid, ub.ch FROM user_bad ub
  ), ident_denied AS MATERIALIZED (
    -- Another holder of the address is refused: blocked, its follow gate, or
    -- one of its own verified addresses for this method is denied.
    SELECT b.uid, c.ch FROM blocked b CROSS JOIN chans c
    UNION SELECT f.uid, f.ch FROM fg_bad f
    UNION
    SELECT d.user_id, c.ch FROM user_idents d JOIN chans c ON c.ch_method = d.kind
     WHERE NOT c.cat_ok
        OR EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = c.ch AND a.v = lower(d.value))
        OR EXISTS (SELECT 1 FROM user_bad ub WHERE ub.uid = d.user_id AND ub.ch = c.ch)
  ), bad_known AS MATERIALIZED (
    SELECT DISTINCT k.node, ud.ch FROM known k JOIN user_denied ud ON ud.uid = k.uid
  ), bad_contact AS MATERIALIZED (
    SELECT DISTINCT nc.node, c.ch FROM node_contacts nc JOIN chans c ON c.ch = nc.cc
     WHERE NOT c.cat_ok OR EXISTS (SELECT 1 FROM addr_bad a WHERE a.ch = c.ch AND a.v = nc.cv_lower)
  ), bad_matched AS MATERIALIZED (
    SELECT DISTINCT mu.node, mu.ch FROM matched mu JOIN ident_denied idn ON idn.uid = mu.uid AND idn.ch = mu.ch
  ), bad_book AS MATERIALIZED (
    SELECT DISTINCT c.ch, m.normalized_value AS v
      FROM public.brand_person_contact_methods m JOIN chans c ON c.ch_method = m.channel
     WHERE m.brand_id = $1 AND m.record_state = 'active'
       AND (m.marketing_consent_state = 'withheld' OR EXISTS (
         SELECT 1 FROM public.brand_person_channel_suppressions s
          WHERE s.brand_person_id = m.brand_person_id AND s.channel = c.ch
            AND s.lifted_at IS NULL AND s.scope IN ('marketing', 'all')))
  ), withheld_book AS MATERIALIZED (
    SELECT DISTINCT c.ch, m.normalized_value AS v
      FROM public.brand_person_contact_methods m JOIN chans c ON c.ch_method = m.channel
     WHERE m.brand_id = $1 AND m.record_state = 'active' AND m.marketing_consent_state = 'withheld'
  ), verdicts AS MATERIALIZED (
    SELECT r.*, r.pre_allowed
      -- issue_4273_send_verdict: identity_blocked
      AND NOT EXISTS (SELECT 1 FROM bad_known x WHERE x.node = r.node AND x.ch = r.ch)
      AND NOT EXISTS (SELECT 1 FROM bad_contact x WHERE x.node = r.node AND x.ch = r.ch)
      -- issue_4273_send_verdict: contact_match_blocked
      AND NOT EXISTS (SELECT 1 FROM bad_matched x WHERE x.node = r.node AND x.ch = r.ch)
      AND NOT EXISTS (SELECT 1 FROM bad_book x WHERE x.ch = r.ch AND x.v = r.contact)
      AS final_allowed
      FROM recipients r
  )
  SELECT v.person_key, v.uid, v.ch, v.contact, v.final_allowed,
    CASE
      WHEN v.final_allowed THEN 'ok'
      WHEN v.contact IS NULL THEN 'no_contact'
      WHEN EXISTS (SELECT 1 FROM withheld_book w WHERE w.ch = v.ch AND w.v = v.contact) THEN 'withheld'
      ELSE 'unsubscribed'
    END,
    -- decided_people keeps one row per address (the refused one first); the
    -- others are the same address reached through another person.
    row_number() OVER (PARTITION BY v.ch, CASE WHEN v.contact IS NOT NULL THEN 'a:' || lower(v.contact) ELSE 'n:' || v.node END
                       ORDER BY v.final_allowed, v.node) = 1
    FROM verdicts v
  $q$, v_idents) USING p_brand_id, p_actor_id, p_source;
END;
$fn$;
ALTER FUNCTION private.issue_4962_send_reasons(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_send_reasons(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- The brand Blast list's rows: exactly decided_people's for 'brand_buyers'.
CREATE OR REPLACE FUNCTION private.issue_4962_buyer_reasons(p_brand_id uuid, p_actor_id uuid)
RETURNS TABLE(person_key text, channel text, normalized_contact text, allowed boolean, consent_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT r.person_key, r.channel, r.normalized_contact, r.allowed, r.consent_reason
    FROM private.issue_4962_send_reasons(p_brand_id, p_actor_id, 'brand_buyers') r
   WHERE r.kept
$fn$;
ALTER FUNCTION private.issue_4962_buyer_reasons(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_4962_buyer_reasons(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Brand roster: every buyer of the brand's live events, one row per person,
-- with the send's consent decision per method (private.issue_4962_buyer_reasons).
-- Readable by any brand member, as the orders behind it already are. Every team
-- member sees the same lines: blocks are read from the brand owner's side (the
-- account the brand sends as), never the viewer's. Buyers whose only orders are
-- on deleted events are left out, as orders RLS hides those orders.
CREATE OR REPLACE FUNCTION public.biz_marketing_brand_roster_v1(p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_actor uuid := auth.uid(); v_owner uuid; v_rows jsonb;
BEGIN
  SELECT b.account_id INTO v_owner FROM public.brands b WHERE b.id = p_brand_id AND b.deleted_at IS NULL;
  IF v_actor IS NULL OR v_owner IS NULL
     OR NOT public.biz_is_brand_member_for_read(p_brand_id, v_actor) THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;

  WITH ids AS MATERIALIZED (
    SELECT i.person_key, i.node, i.display_name, i.buyer_email, i.buyer_phone
      FROM public.issue_4273_combined_identities(p_brand_id, '["brand_buyers"]'::jsonb) i
     WHERE i.subject = 'buyer'
  ), reasons AS MATERIALIZED (
    SELECT r.* FROM private.issue_4962_buyer_reasons(p_brand_id, v_owner) r
  ), people AS MATERIALIZED (
    SELECT i.person_key,
      (array_agg(i.display_name ORDER BY i.node)
        FILTER (WHERE NULLIF(btrim(i.display_name), '') IS NOT NULL))[1] AS name,
      array_agg(DISTINCT i.buyer_email) FILTER (WHERE i.buyer_email IS NOT NULL) AS emails,
      (array_agg(i.buyer_phone ORDER BY i.node)
        FILTER (WHERE NULLIF(btrim(i.buyer_phone), '') IS NOT NULL))[1] AS phone
      FROM ids i GROUP BY i.person_key
  ), ords AS MATERIALIZED (
    -- This brand's paid and part-refunded orders on live events, each email folded once.
    SELECT lower(btrim(x.buyer_email)) AS em, x.id, x.total_cents, x.currency, x.created_at,
      COALESCE(x.confirmed_at, x.created_at) AS at, ev.id AS event_id, ev.title
      FROM public.orders x
      JOIN public.events ev ON ev.id = x.event_id AND ev.brand_id = p_brand_id AND ev.deleted_at IS NULL
     WHERE x.payment_status IN ('paid', 'partial_refund') AND btrim(COALESCE(x.buyer_email, '')) <> ''
  ), totals AS MATERIALIZED (
    SELECT p.person_key, count(*)::integer AS order_count, COALESCE(sum(o.total_cents), 0)::bigint AS total_spend_minor,
      (array_agg(o.currency ORDER BY o.created_at DESC, o.id))[1] AS currency,
      (array_agg(o.at ORDER BY o.created_at DESC, o.id))[1] AS last_at,
      (array_agg(o.event_id ORDER BY o.created_at DESC, o.id))[1] AS last_event_id,
      (array_agg(o.title ORDER BY o.created_at DESC, o.id))[1] AS last_event_name
      FROM people p CROSS JOIN LATERAL unnest(p.emails) e(em) JOIN ords o USING (em)
     GROUP BY p.person_key
  ), shaped AS MATERIALIZED (
    SELECT COALESCE(p.emails[1], p.person_key) AS key, COALESCE(p.name, 'Anonymous buyer') AS name,
      p.emails[1] AS email, p.phone,
      o.order_count, o.total_spend_minor, o.currency, o.last_at, o.last_event_id, o.last_event_name,
      COALESCE(e.allowed, false) AS email_ok, COALESCE(s.allowed, false) AS sms_ok,
      e.consent_reason AS email_reason, s.consent_reason AS sms_reason
      FROM people p
      JOIN totals o ON o.person_key = p.person_key
      LEFT JOIN reasons e ON e.person_key = p.person_key AND e.channel = 'email'
      LEFT JOIN reasons s ON s.person_key = p.person_key AND s.channel = 'sms'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'key', x.key, 'name', x.name, 'email', x.email, 'phone', x.phone,
    'orderCount', x.order_count, 'totalSpendMinor', x.total_spend_minor, 'currency', x.currency,
    'lastAt', x.last_at, 'lastEventId', x.last_event_id, 'lastEventName', x.last_event_name,
    'emailOk', x.email_ok, 'smsOk', x.sms_ok, 'emailReason', x.email_reason, 'smsReason', x.sms_reason
  ) ORDER BY x.last_at DESC NULLS LAST, x.key), '[]'::jsonb)
    INTO v_rows
  FROM shaped x;
  RETURN jsonb_build_object('rows', v_rows);
END;
$fn$;
ALTER FUNCTION public.biz_marketing_brand_roster_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.biz_marketing_brand_roster_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_brand_roster_v1(uuid) TO authenticated, service_role;

DO $catalog$
DECLARE v_fn regprocedure;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.biz_brand_followers_reach_v1(uuid)'::regprocedure,
    'public.biz_marketing_brand_roster_v1(uuid)'::regprocedure
  ] LOOP
    IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'issue_4962_followers_reach_grant:%', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.issue_4962_followers_reach(uuid)'::regprocedure,
    'private.issue_4962_buyer_reasons(uuid,uuid)'::regprocedure,
    'private.issue_4962_send_reasons(uuid,uuid,text)'::regprocedure,
    'private.issue_4962_follower_pushable(uuid,uuid)'::regprocedure,
    'public.issue_4273_decided_people(uuid,uuid,jsonb,text)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'issue_4962_followers_reach_grant:%', v_fn;
    END IF;
  END LOOP;
  IF position('has_completed_onboarding' IN pg_get_functiondef('private.issue_4962_eligible(uuid[])'::regprocedure)) > 0
     OR position('has_completed_onboarding' IN pg_get_functiondef('public.issue_4273_combined_identities(uuid,jsonb)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'issue_4962_onboarding_rule_still_present';
  END IF;
END;
$catalog$;

COMMIT;
