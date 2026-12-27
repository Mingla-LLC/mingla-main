-- issue #4931: read is not done.
--
-- A Host alert that asks for something ("Review guests") stays in "Needs you", with its button, until
-- the thing itself is dealt with or the person removes the row. Reading it, or marking everything
-- read, changes neither.
--
-- 1. private.inbox_asking_kinds_v1: the kinds that can be asked about. The only list of them here.
--    inbox_still_open_v1: the one place that says whether the thing behind a row still waits.
-- 2. inbox_open_v1: what the Host app asks. Read only, the caller's own rows, brands they are on.
--    It reads the rows of those kinds only, and asks once per brand whether the caller sees its money.
-- 3. inbox_remove_v1: "Clear read" leaves a row that still waits, as it does for Explorer's requests.
--
-- Nothing here writes to, or changes, a payment, a payout or a dispute. It only reads their state.
-- Undo: restore inbox_remove_v1 from 20290325004931 and drop the three new functions.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.inbox_asking_kinds_v1() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    'business.dispute_opened', 'business.dispute_action_needed', 'business.payout_failed',
    'business.payout_waiting_for_bank', 'business.payouts_paused', 'business.installment_at_risk',
    'business.venue_till_paid_late', 'business.venue_till_tap_not_completed', 'stripe.payout_failed',
    'stripe.bank_verification_failed', 'stripe.account_deauthorized', 'stripe.payout_release_blocked_kyc',
    'stripe.kyc_stall_reminder', 'stripe.deadline_warning_7d', 'stripe.deadline_warning_3d',
    'stripe.deadline_warning_1d', 'business.rsvp_approval_requested', 'business.stay_request_received',
    'business.stay_reconciliation_attention', 'business.brand_invite_pending', 'business.gig.counter',
    'business.gig.dispute', 'business.gig.posts_submitted', 'business.gig.script_ready', 'business.gig.video_ready']
$$;

-- true: it still waits for this person. false: it does not. null: nothing in the database can tell,
-- so the app goes by whether the row was read, as before.
--
-- Every state is looked up together with the row's own brand, and only for someone on that brand:
-- a person can edit their own rows, so an id on a row is never trusted by itself.
--
-- p_money: whether p_me sees p_brand's payments, for a caller that has just asked. Left out, it is asked here.
CREATE FUNCTION public.inbox_still_open_v1(
  p_me uuid, p_type text, p_brand uuid, p_related text, p_data jsonb, p_made timestamptz,
  p_money boolean DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid := CASE WHEN pg_input_is_valid(p_related, 'uuid') THEN p_related::uuid END;
  v_text text;
  v_other uuid;
  v_open boolean;
BEGIN
  IF p_me IS NULL OR p_brand IS NULL OR p_type IS NULL OR p_type <> ALL (private.inbox_asking_kinds_v1()) THEN
    RETURN NULL;
  END IF;

  -- Someone invited is not on the brand yet. The same three checks as the list of their invitations:
  -- deleting a brand leaves its invitations pending, and that list leaves them out.
  IF p_type = 'business.brand_invite_pending' THEN
    SELECT i.status = 'pending' AND i.expires_at > now() AND b.deleted_at IS NULL INTO v_open
      FROM public.brand_invitations i JOIN public.brands b ON b.id = i.brand_id
     WHERE i.id = v_id AND i.brand_id = p_brand;
    RETURN v_open;
  END IF;

  -- Not theirs to deal with any more. The roles are the ones each alert is sent to.
  IF p_type LIKE 'stripe.%' OR p_type LIKE 'business.payout%' OR p_type LIKE 'business.dispute%'
     OR p_type = 'business.installment_at_risk' THEN
    IF COALESCE(p_money, public.biz_can_view_payments_for_brand(p_brand, p_me)) IS NOT TRUE THEN RETURN false; END IF;
  ELSIF p_type = 'business.rsvp_approval_requested' THEN
    IF public.biz_brand_effective_rank(p_brand, p_me) < public.biz_role_rank('event_manager') THEN RETURN false; END IF;
  ELSIF p_type LIKE 'business.stay%' THEN
    IF public.biz_brand_effective_rank(p_brand, p_me) < public.biz_role_rank('finance_manager') THEN RETURN false; END IF;
  -- A till alert can be for venue staff, who have no rank.
  ELSIF NOT EXISTS (
      SELECT 1 FROM public.brands b WHERE b.id = p_brand AND b.deleted_at IS NULL AND (b.account_id = p_me OR EXISTS (
        SELECT 1 FROM public.brand_team_members m
         WHERE m.brand_id = b.id AND m.user_id = p_me AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL))) THEN
    RETURN false;
  END IF;

  CASE
    -- Waiting for the host's answer. Once it is sent, the bank decides. Past its last day nobody can answer;
    -- without a known last day it waits. An alert that a newer one took over does not wait beside it.
    WHEN p_type = 'business.dispute_action_needed' AND p_data->>'disputeNow' = 'newer' THEN v_open := false;
    WHEN p_type IN ('business.dispute_opened', 'business.dispute_action_needed') THEN
      SELECT d.status IN ('needs_response', 'warning_needs_response') AND COALESCE(d.evidence_due_by > now(), true) INTO v_open
        FROM public.stripe_disputes d WHERE d.stripe_dispute_id = p_related AND d.brand_id = p_brand;
      IF v_open IS NULL THEN
        SELECT NOT d.is_resolved AND lower(d.status) IN ('pending', 'awaiting-merchant-feedback')
               AND COALESCE(d.response_due_by > now(), true) INTO v_open
          FROM public.paystack_disputes d WHERE d.paystack_dispute_id = p_related AND d.brand_id = p_brand;
      END IF;

    -- The payout, as the Payments page itself reads it: these are the three states that wait for the host.
    WHEN p_type IN ('business.payout_failed', 'business.payout_waiting_for_bank', 'stripe.payout_failed',
                    'stripe.payout_release_blocked_kyc') THEN
      v_text := COALESCE(p_data->>'releaseId', p_data->>'release_id');
      v_other := CASE WHEN pg_input_is_valid(v_text, 'uuid') THEN v_text::uuid
                      -- Its related id is the bank payout, not Mingla's own release.
                      WHEN p_type <> 'stripe.payout_failed' THEN v_id END;
      SELECT public.payout_screen_host_state(r.status, r.error_message, r.releasable_at, false, now(), r.provider_available_on)
             IN ('needs_you', 'couldnt_send', 'waiting_for_bank') INTO v_open
        FROM public.brand_payout_releases r WHERE r.id = v_other AND r.brand_id = p_brand;

    -- A pause is one row while it lasts. One that began after this alert has an alert of its own.
    WHEN p_type = 'business.payouts_paused' THEN
      v_open := EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = p_brand AND h.paused_at <= p_made);

    WHEN p_type = 'business.installment_at_risk' THEN
      SELECT i.status = 'failed' INTO v_open
        FROM public.order_installments i JOIN public.orders o ON o.id = i.order_id JOIN public.events e ON e.id = o.event_id
       WHERE i.id = v_id AND e.brand_id = p_brand;

    -- Kept or refunded, as the till decides whether to ask (latePayments in tillPayModel.ts).
    WHEN p_type = 'business.venue_till_paid_late' THEN
      SELECT p.paid_late AND p.late_kept_at IS NULL AND p.state IN ('paid', 'partially_refunded')
             AND p.amount_minor + p.tip_minor > COALESCE((
               SELECT sum(r.amount_minor + r.tip_minor) FROM public.venue_till_refunds r WHERE r.payment_id = p.id), 0)
        INTO v_open
        FROM public.venue_till_payments p JOIN public.venue_till_sales s ON s.id = p.sale_id
       WHERE p.id = v_id AND s.brand_id = p_brand;

    -- The tap is over; its check still has to be paid, or voided.
    WHEN p_type = 'business.venue_till_tap_not_completed' THEN
      SELECT s.state IN ('open', 'paying') INTO v_open
        FROM public.door_tap_intents t JOIN public.venue_till_payments p ON p.id = t.till_payment_id
        JOIN public.venue_till_sales s ON s.id = p.sale_id
       WHERE t.id = v_id AND s.brand_id = p_brand;

    WHEN p_type = 'stripe.bank_verification_failed' THEN
      SELECT x.status IN ('verification_failed', 'errored') INTO v_open
        FROM public.stripe_external_accounts x WHERE x.stripe_external_account_id = p_related AND x.brand_id = p_brand;

    WHEN p_type = 'stripe.account_deauthorized' THEN
      SELECT a.detached_at IS NOT NULL INTO v_open FROM public.stripe_connect_accounts a WHERE a.brand_id = p_brand;

    -- What makes stripe-kyc-stall-reminder send these (requirementsHasDue in stripeKycRemediation.ts).
    WHEN p_type = 'stripe.kyc_stall_reminder' OR p_type LIKE 'stripe.deadline_warning_%' THEN
      SELECT a.detached_at IS NULL AND NOT a.charges_enabled AND (
               due.now OR (COALESCE(a.requirements->>'disabled_reason', '') <> 'requirements.pending_verification'
                           AND (due.later OR a.requirements->>'disabled_reason' IS NOT NULL)))
        INTO v_open
        FROM public.stripe_connect_accounts a
        CROSS JOIN LATERAL (SELECT
          COALESCE(NULLIF(a.requirements->'currently_due', 'null'), '[]') <> '[]'
            OR COALESCE(NULLIF(a.requirements->'past_due', 'null'), '[]') <> '[]' AS now,
          COALESCE(NULLIF(a.requirements->'eventually_due', 'null'), '[]') <> '[]' AS later) due
       WHERE a.brand_id = p_brand;

    -- One row can stand for several guests: it waits for the last of them. Someone who asked after
    -- it was made has a row of their own.
    WHEN p_type = 'business.rsvp_approval_requested' THEN
      v_text := COALESCE(p_data->>'eventId', p_data->>'event_id');
      IF pg_input_is_valid(v_text, 'uuid') THEN
        SELECT e.deleted_at IS NULL AND e.status NOT IN ('cancelled', 'ended') AND EXISTS (
                 SELECT 1 FROM public.event_rsvps r
                  WHERE r.event_id = e.id AND r.approval_status = 'pending' AND r.rsvp_status = 'going'
                    AND r.created_at <= p_made)
          INTO v_open FROM public.events e WHERE e.id = v_text::uuid AND e.brand_id = p_brand;
      END IF;

    WHEN p_type LIKE 'business.stay%' THEN
      v_text := COALESCE(p_data->>'stayGroupId', p_data->>'stay_group_id');
      IF pg_input_is_valid(v_text, 'uuid') THEN
        SELECT CASE WHEN p_type = 'business.stay_request_received' THEN g.state = 'request_pending'
               -- A refund that failed, or a payment still to be sent back or checked by hand.
               ELSE EXISTS (
                 SELECT 1 FROM public.stay_refunds f WHERE f.group_id = g.id AND f.state IN ('failed', 'manual_reconciliation')
                   AND NOT EXISTS (SELECT 1 FROM public.stay_refunds x
                                    WHERE x.payment_attempt_id = f.payment_attempt_id AND x.state = 'succeeded' AND x.created_at > f.created_at))
               OR EXISTS (
                 SELECT 1 FROM public.stay_payment_attempts t WHERE t.group_id = g.id AND t.state IN ('refund_due', 'ambiguous')
                   AND NOT EXISTS (SELECT 1 FROM public.stay_refunds x WHERE x.payment_attempt_id = t.id AND x.state = 'succeeded'))
               END
          INTO v_open FROM public.stay_reservation_groups g WHERE g.id = v_text::uuid AND g.brand_id = p_brand;
      END IF;

    WHEN p_type LIKE 'business.gig.%' THEN
      v_text := COALESCE(p_data->>'contractId', p_data->>'contract_id');
      IF pg_input_is_valid(v_text, 'uuid') THEN
        SELECT CASE p_type
                 WHEN 'business.gig.script_ready' THEN c.state = 'script_sent'
                 WHEN 'business.gig.video_ready' THEN c.state = 'delivered'
                 WHEN 'business.gig.posts_submitted' THEN c.state = 'posts_submitted'
                 -- The checks gig_counter_respond makes before it takes an answer.
                 WHEN 'business.gig.counter' THEN c.state = 'offered' AND EXISTS (
                   SELECT 1 FROM public.gig_change_proposals q
                    WHERE q.contract_id = c.id AND q.proposed_by = 'creator' AND q.reason = 'price' AND q.status = 'open'
                      AND q.expires_at > now() AND q.from_version = c.current_terms_version)
                 -- Once it is escalated, Mingla decides.
                 ELSE EXISTS (SELECT 1 FROM public.gig_disputes q WHERE q.contract_id = c.id AND q.status IN ('open', 'settling'))
               END
          INTO v_open FROM public.gig_contracts c WHERE c.id = v_text::uuid AND c.brand_id = p_brand;
      END IF;
  END CASE;
  RETURN v_open;
END;
$$;
COMMENT ON FUNCTION public.inbox_still_open_v1(uuid, text, uuid, text, jsonb, timestamptz, boolean) IS
  '#4931: whether the thing behind a Host alert still waits for this person. Null: nothing can tell.';

-- One object, not rows: a list of rows is cut off at 1,000 on the way to the app.
CREATE FUNCTION public.inbox_open_v1(p_app text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := public.inbox_person_v1(p_app); v_all jsonb;
BEGIN
  WITH mine AS MATERIALIZED (
    SELECT n.id, n.type, n.brand_id, n.related_id, n.data, n.created_at, n.read_at
      FROM public.notifications n
     WHERE n.user_id = v_me AND n.deleted_at IS NULL AND n.in_app_suppressed_at IS NULL AND n.stack IS NULL
       AND n.type = ANY (private.inbox_asking_kinds_v1()) AND public.inbox_owns_v1(p_app, n.type, n.stack)),
  -- The same question for every payment row of a brand, so it is asked once for each brand.
  money AS MATERIALIZED (
    SELECT b.brand_id, public.biz_can_view_payments_for_brand(b.brand_id, v_me) IS TRUE AS sees
      FROM (SELECT DISTINCT m.brand_id FROM mine m WHERE m.brand_id IS NOT NULL) b)
  SELECT jsonb_build_object(
           'open', COALESCE(jsonb_agg(s.id ORDER BY s.created_at DESC) FILTER (WHERE s.waits), '[]'),
           -- Settled before it was read, for example by a teammate. A read row in neither list asks for nothing.
           'done', COALESCE(jsonb_agg(s.id ORDER BY s.created_at DESC) FILTER (WHERE NOT s.waits AND s.read_at IS NULL), '[]'))
    INTO v_all
    FROM (SELECT m.id, m.read_at, m.created_at,
                 public.inbox_still_open_v1(v_me, m.type, m.brand_id, m.related_id, m.data, m.created_at, y.sees) AS waits
            FROM mine m LEFT JOIN money y ON y.brand_id = m.brand_id) s;
  RETURN v_all;
END;
$$;

-- As in 20290325004931, and "Clear read" also leaves a Host row that still waits.
CREATE OR REPLACE FUNCTION public.inbox_remove_v1(p_app text, p_ids uuid[] DEFAULT NULL, p_brand uuid DEFAULT NULL)
RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_me uuid := public.inbox_person_v1(p_app); v_done uuid[];
BEGIN
  WITH done AS (
    UPDATE public.notifications n SET deleted_at = now()
     WHERE n.user_id = v_me AND n.deleted_at IS NULL
       AND public.inbox_owns_v1(p_app, n.type, n.stack)
       AND CASE WHEN p_ids IS NOT NULL THEN n.id = ANY (p_ids)
                ELSE (n.read_at IS NOT NULL OR n.is_read IS TRUE)
                 AND (p_app = 'explorer' OR p_brand IS NULL OR n.brand_id IS NULL OR n.brand_id = p_brand)
                 AND NOT (n.type = 'friend_request_received' AND EXISTS (
                       SELECT 1 FROM public.friend_requests r
                        WHERE r.receiver_id = v_me AND r.status = 'pending' AND r.id::text = n.related_id))
                 AND NOT (n.type = 'pair_request_received' AND EXISTS (
                       SELECT 1 FROM public.pair_requests r
                        WHERE r.receiver_id = v_me AND r.status = 'pending' AND r.id::text = n.related_id))
                 AND NOT (n.type = 'collaboration_invite_received' AND EXISTS (
                       SELECT 1 FROM public.collaboration_invites r
                        WHERE r.invited_user_id = v_me AND r.status = 'pending'
                          AND n.related_id IN (r.id::text, r.session_id::text)))
                 AND public.inbox_still_open_v1(v_me, n.type, n.brand_id, n.related_id, n.data, n.created_at) IS NOT TRUE
           END
    RETURNING n.id)
  SELECT COALESCE(array_agg(id), '{}') INTO v_done FROM done;
  RETURN v_done;
END;
$$;

REVOKE ALL ON FUNCTION private.inbox_asking_kinds_v1(),
  public.inbox_still_open_v1(uuid, text, uuid, text, jsonb, timestamptz, boolean), public.inbox_open_v1(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbox_open_v1(text) TO authenticated;
COMMIT;
