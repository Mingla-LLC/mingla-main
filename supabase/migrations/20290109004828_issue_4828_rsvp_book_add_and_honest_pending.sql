-- #4828 — a going guest who is not in the Book yet is "being added", not
-- "waiting on a duplicate check"; and the guest is added to the Book the moment
-- their RSVP becomes going + approved.
--
-- WHAT WAS WRONG. biz_marketing_event_roster_v1 and
-- biz_marketing_event_audiences_v1 (20281205004596, #4596) called every going +
-- approved RSVP without a live Book link "pending review". Nothing checked for a
-- duplicate review. The Book adds RSVP guests through the 5-minute ingest job
-- (cron issue_2290_brand_person_ingest_worker -> brand-person-ingest-worker), so
-- for up to about 5 minutes after every RSVP or approval the Blasts screen sent
-- the host to a review that did not exist (investigation on #4828).
--
--   state        issue_4828_rsvp_book_state(brand, rsvp) is the one owner of
--                what an unlinked going guest is waiting for:
--                  review  an open brand_person_identity_conflicts row for that
--                          RSVP (the host's duplicate check, real)
--                  adding  the Book job still has work queued for it
--                  outside neither (for example a guest with no contact, or a
--                          dead outbox row): not in the Book, nothing pending
--   discovery    pendingReviewCount counts only `review`; addingCount is new.
--   roster       the unlinked branch returns role pending (review), adding or
--                outside. Older Host builds read any unknown role as a plain
--                guest, so they stop showing the false message as well.
--   instant add  issue_4828_add_rsvp_to_book_now(rsvp) runs the job's own step
--                for one guest: it claims that RSVP's due outbox rows the way
--                biz_claim_brand_person_ingest does, calls the job's resolver
--                biz_resolve_brand_person_source_derived('event_rsvp', id)
--                (same duplicate detection, same conflict rows, same consent
--                grading), and finishes the rows with
--                biz_finish_brand_person_ingest, as the worker does. It runs in
--                a sub-transaction with a 3 s lock timeout; any error rolls it
--                back, leaves the rows queued for the job and never fails the
--                RSVP write. The job stays the backstop.
--   triggers     issue_4828_event_rsvp_book_now_ins / _upd fire when a row
--                becomes going + approved, AFTER issue_1770_event_rsvp_ingest
--                (AFTER ROW triggers fire in name order), so the outbox row the
--                enqueue trigger just wrote is there to claim.
--
-- Consent is never widened. The resolver is unchanged (an RSVP source grades no
-- marketing consent), and every count, quote and send still decides through
-- issue_4273_decided_people and issue_4273_send_verdict. The instant add only
-- moves forward in time what the job does a few minutes later.
--
-- Invariant (declared in the pg17 test): I-4828-PENDING-REVIEW-IS-A-REAL-REVIEW.
-- Static SQL only.

BEGIN;

-- ── State: one owner for an unlinked going guest ────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_4828_rsvp_book_state(p_brand_id uuid, p_rsvp_id uuid)
RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.brand_person_identity_conflicts c
       WHERE c.brand_id = p_brand_id AND c.source_kind = 'event_rsvp'
         AND c.source_id = p_rsvp_id AND c.status = 'open') THEN 'review'
    WHEN EXISTS (
      SELECT 1 FROM public.brand_person_ingest_outbox o
       WHERE o.source_kind = 'event_rsvp' AND o.source_id = p_rsvp_id
         AND (o.status IN ('pending', 'processing')
              OR (o.status = 'retryable' AND o.next_attempt_at <= now() + interval '10 minutes'))) THEN 'adding'
    ELSE 'outside'
  END
$fn$;

COMMENT ON FUNCTION public.issue_4828_rsvp_book_state(uuid, uuid) IS
  '#4828: what a going RSVP guest with no live Book link is waiting for. review = an open '
  'identity conflict (the host''s duplicate check); adding = the Book ingest job still has '
  'work queued; outside = neither.';

-- ── Discovery: pendingReviewCount is a real review; addingCount is new ──────
-- Same body as 20281205004596 except the pending count.
CREATE OR REPLACE FUNCTION public.biz_marketing_event_audiences_v1(p_actor_id uuid, p_brand_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE
  v_event record; v_sources jsonb; v_people integer; v_buyers integer; v_guests integer;
  v_pending integer; v_adding integer; v_out jsonb := '[]'::jsonb;
BEGIN
  -- marketing_manager (20) and up: an event_manager (40), who reads the event
  -- Blasts roster, passes; a scanner (10) does not.
  IF auth.uid() IS DISTINCT FROM p_actor_id
     OR COALESCE(public.biz_brand_effective_rank(p_brand_id, p_actor_id), -1) < public.biz_role_rank('marketing_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;

  FOR v_event IN
    SELECT e.id, e.title, e.event_type,
      (SELECT min(d.start_at) FROM public.event_dates d WHERE d.event_id = e.id) AS starts_at
      FROM public.events e
     WHERE e.brand_id = p_brand_id AND e.deleted_at IS NULL
       AND (EXISTS (SELECT 1 FROM public.orders o
                     WHERE o.event_id = e.id AND o.payment_status IN ('paid', 'partial_refund'))
            OR EXISTS (SELECT 1 FROM public.event_rsvps r
                        WHERE r.event_id = e.id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'))
     ORDER BY 4 DESC NULLS LAST, e.title, e.id
  LOOP
    v_sources := jsonb_build_array('event:' || v_event.id::text);
    v_people := COALESCE((public.issue_4273_source_totals(p_brand_id, v_sources) ->> 'peopleCount')::integer, 0);
    SELECT count(DISTINCT i.person_key) FILTER (WHERE i.subject = 'buyer')::integer,
           count(DISTINCT i.person_key) FILTER (WHERE i.subject = 'book')::integer
      INTO v_buyers, v_guests
      FROM public.issue_4273_combined_identities(p_brand_id, v_sources) i;
    -- #4828: a going guest not (yet) linked to an active Book person is waiting
    -- on the host only when a real duplicate review is open; while the Book job
    -- still has work queued for them they are being added.
    SELECT count(*) FILTER (WHERE s.state = 'review')::integer,
           count(*) FILTER (WHERE s.state = 'adding')::integer
      INTO v_pending, v_adding
      FROM public.event_rsvps r
      CROSS JOIN LATERAL (SELECT public.issue_4828_rsvp_book_state(p_brand_id, r.id) AS state) s
     WHERE r.event_id = v_event.id AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
       AND NOT EXISTS (
         SELECT 1 FROM public.brand_person_source_links l
           JOIN public.brand_people bp ON bp.id = l.brand_person_id
          WHERE l.source_kind = 'event_rsvp' AND l.source_id = r.id AND l.brand_id = p_brand_id
            AND l.detached_at IS NULL AND bp.brand_id = p_brand_id
            AND bp.record_status = 'active' AND bp.deleted_at IS NULL);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'eventId', v_event.id, 'title', v_event.title, 'eventType', v_event.event_type,
      'name', public.issue_4273_source_name(p_brand_id, 'event:' || v_event.id::text),
      'startsAt', v_event.starts_at, 'buyerCount', v_buyers, 'guestCount', v_guests,
      'peopleCount', v_people, 'pendingReviewCount', v_pending, 'addingCount', v_adding));
  END LOOP;
  RETURN v_out;
END;
$fn$;

-- ── Roster: pending, adding or outside, from the same owner ─────────────────
-- Same body as 20281205004596 except the unlinked-guest branch.
CREATE OR REPLACE FUNCTION public.biz_marketing_event_roster_v1(
  p_actor_id uuid, p_brand_id uuid, p_event_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $fn$
DECLARE v_sources jsonb; v_title text; v_rows jsonb;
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

  WITH ids AS MATERIALIZED (
    SELECT i.* FROM public.issue_4273_combined_identities(p_brand_id, v_sources) i
  ), email AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok,
      bool_or(NOT d.allowed AND d.normalized_contact IS NOT NULL) AS refused
      FROM public.issue_4273_decided_people(p_actor_id, p_brand_id, v_sources, 'email') d
     GROUP BY d.person_key
  ), sms AS MATERIALIZED (
    SELECT d.person_key, bool_or(d.allowed AND d.normalized_contact IS NOT NULL) AS ok
      FROM public.issue_4273_decided_people(p_actor_id, p_brand_id, v_sources, 'sms') d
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
      COALESCE(s.ok, false) AS sms_ok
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
      lower(btrim(r.guest_email)), NULL, NULL, NULL, NULL, NULL, r.created_at, false, false, false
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
    'emailOk', x.email_ok, 'emailRefused', x.email_refused, 'smsOk', x.sms_ok
  ) ORDER BY CASE WHEN x.role IN ('adding', 'pending', 'outside') THEN 1 ELSE 0 END, x.name, x.key), '[]'::jsonb)
    INTO v_rows
  FROM shaped x;
  RETURN jsonb_build_object('eventTitle', v_title, 'rows', v_rows);
END;
$fn$;

-- ── Instant add: the Book job's own step, for one RSVP, now ─────────────────
-- Returns what happened, for tests and logs: the resolver's linkOutcome
-- (linked / already_linked / conflict / unlinked / retired), 'nothing_queued',
-- 'in_flight' (the job holds this guest right now) or 'deferred' (an error;
-- the rows stay queued for the job).
CREATE OR REPLACE FUNCTION public.issue_4828_add_rsvp_to_book_now(p_rsvp_id uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '3s'
AS $fn$
DECLARE v_ids uuid[]; v_id uuid; v_outcome jsonb;
BEGIN
  BEGIN
    -- The job is resolving this guest right now (a fresh claim): leave it to it.
    IF EXISTS (
      SELECT 1 FROM public.brand_person_ingest_outbox o
       WHERE o.source_kind = 'event_rsvp' AND o.source_id = p_rsvp_id
         AND o.status = 'processing' AND o.locked_at >= now() - interval '15 minutes') THEN
      RETURN 'in_flight';
    END IF;
    -- Claim exactly what biz_claim_brand_person_ingest would claim for this RSVP.
    WITH claimed AS (
      SELECT o.id FROM public.brand_person_ingest_outbox o
       WHERE o.source_kind = 'event_rsvp' AND o.source_id = p_rsvp_id
         AND o.status IN ('pending', 'retryable') AND o.next_attempt_at <= now()
       ORDER BY o.next_attempt_at, o.created_at, o.id
       FOR UPDATE SKIP LOCKED
    ), taken AS (
      UPDATE public.brand_person_ingest_outbox o
         SET status = 'processing', locked_at = now(), updated_at = now()
        FROM claimed WHERE o.id = claimed.id
      RETURNING o.id, o.created_at
    )
    SELECT array_agg(t.id ORDER BY t.created_at, t.id) INTO v_ids FROM taken t;
    IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN
      RETURN 'nothing_queued';
    END IF;
    -- The job's resolver, unchanged: duplicate detection, conflict rows and
    -- consent grading are exactly the job's.
    v_outcome := public.biz_resolve_brand_person_source_derived('event_rsvp', p_rsvp_id);
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM public.biz_finish_brand_person_ingest(v_id, true, NULL);
    END LOOP;
    RETURN COALESCE(v_outcome ->> 'linkOutcome', 'unlinked');
  EXCEPTION WHEN OTHERS THEN
    -- Everything above rolls back; the rows stay queued and the 5-minute job
    -- adds the guest as before. Never fails the RSVP write.
    RAISE WARNING 'issue_4828_instant_book_add_deferred rsvp=% sqlstate=%', p_rsvp_id, SQLSTATE;
    RETURN 'deferred';
  END;
END;
$fn$;

COMMENT ON FUNCTION public.issue_4828_add_rsvp_to_book_now(uuid) IS
  '#4828: runs the Book ingest job''s own step (claim, biz_resolve_brand_person_source_derived, '
  'biz_finish_brand_person_ingest) for one RSVP at once. Any error rolls back and leaves the '
  'outbox rows for the job.';

CREATE OR REPLACE FUNCTION public.tg_issue_4828_rsvp_book_now()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM public.issue_4828_add_rsvp_to_book_now(NEW.id);
  RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS issue_4828_event_rsvp_book_now_ins ON public.event_rsvps;
DROP TRIGGER IF EXISTS issue_4828_event_rsvp_book_now_upd ON public.event_rsvps;
-- Name order puts both after issue_1770_event_rsvp_ingest (the enqueue).
CREATE TRIGGER issue_4828_event_rsvp_book_now_ins
  AFTER INSERT ON public.event_rsvps FOR EACH ROW
  WHEN (NEW.rsvp_status = 'going' AND NEW.approval_status = 'approved')
  EXECUTE FUNCTION public.tg_issue_4828_rsvp_book_now();
CREATE TRIGGER issue_4828_event_rsvp_book_now_upd
  AFTER UPDATE OF rsvp_status, approval_status ON public.event_rsvps FOR EACH ROW
  WHEN (NEW.rsvp_status = 'going' AND NEW.approval_status = 'approved'
        AND (OLD.rsvp_status IS DISTINCT FROM 'going' OR OLD.approval_status IS DISTINCT FROM 'approved'))
  EXECUTE FUNCTION public.tg_issue_4828_rsvp_book_now();

-- ── Grants ──────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.issue_4828_rsvp_book_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.issue_4828_add_rsvp_to_book_now(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4828_add_rsvp_to_book_now(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.tg_issue_4828_rsvp_book_now() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.biz_marketing_event_audiences_v1(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_event_audiences_v1(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.biz_marketing_event_roster_v1(uuid, uuid, uuid) TO authenticated;

COMMIT;
