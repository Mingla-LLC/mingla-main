import type { Reemit } from "./issue_3645_reemit_hunks.ts";

/**
 * #3645 (audit item 5): a source refund that reached failed_terminal stays
 * stopped. The migration re-emits five money functions from their latest
 * definitions; these are the only differences.
 */
export const SOURCE_REFUND_STOP_TARGET =
  "supabase/migrations/20281207003645_issue_3645_source_refund_terminal_stop.sql";

export const SOURCE_REFUND_STOP_REEMITS: Reemit[] = [
  {
    fn: "claim_source_refund_operations",
    source: "supabase/migrations/20270411002079_issue_2079_paystack_late_refund_identity.sql",
    target: SOURCE_REFUND_STOP_TARGET,
    hunks: [{
      name: "skip a row with a failed_terminal leg",
      old: `    WHERE financial_state <> 'reconciled'
      AND NOT (`,
      new: `    WHERE financial_state <> 'reconciled'
      AND buyer_state <> 'failed_terminal' AND fee_state <> 'failed_terminal'
      AND NOT (`,
    }],
  },
  {
    fn: "issue_3391_claim_source_refund_operation",
    source: "supabase/migrations/20270710003391_issue_3391_venue_staff_cancel_refund.sql",
    target: SOURCE_REFUND_STOP_TARGET,
    hunks: [{
      name: "skip a row with a failed_terminal leg",
      old: `     AND sr.financial_state <> 'reconciled'
`,
      new: `     AND sr.financial_state <> 'reconciled'
     AND sr.buyer_state <> 'failed_terminal' AND sr.fee_state <> 'failed_terminal'
`,
    }],
  },
  {
    fn: "schedule_source_refund_retry",
    source: "supabase/migrations/20270131001221_issue_1221_source_refund_control_plane.sql",
    target: SOURCE_REFUND_STOP_TARGET,
    hunks: [{
      name: "leave a stopped row as it is (release the lease only)",
      old: `  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  SELECT count(*)::integer INTO v_attempts`,
      new: `  IF NOT FOUND THEN RAISE EXCEPTION 'refund_not_found'; END IF;
  IF v.buyer_state='failed_terminal' OR v.fee_state='failed_terminal' THEN
    UPDATE public.source_refunds SET lease_owner=NULL,leased_at=NULL
    WHERE id=v.id RETURNING * INTO v;
    RETURN public.issue_1221_source_refund_summary(v);
  END IF;
  SELECT count(*)::integer INTO v_attempts`,
    }],
  },
  {
    fn: "admin_request_source_refund_action",
    source: "supabase/migrations/20270131001221_issue_1221_source_refund_control_plane.sql",
    target: SOURCE_REFUND_STOP_TARGET,
    hunks: [{
      name: "retry_terminal clears the old refund id when it re-queues the buyer leg",
      old: `      active_fee_attempt_no=active_fee_attempt_no+
        CASE WHEN fee_state='failed_terminal' THEN 1 ELSE 0 END,`,
      new: `      active_fee_attempt_no=active_fee_attempt_no+
        CASE WHEN fee_state='failed_terminal' THEN 1 ELSE 0 END,
      provider_refund_id=CASE WHEN buyer_state='failed_terminal' THEN NULL ELSE provider_refund_id END,`,
    }],
  },
  {
    fn: "record_source_refund_provider_event",
    source: "supabase/migrations/20270403001930_issue_1930_checkout_current_truth.sql",
    target: SOURCE_REFUND_STOP_TARGET,
    hunks: [
      {
        name: "a retried ticket refund that succeeds clears a failed_terminal session",
        old: `    WHERE id=v_refund.subject_id AND reversal_state='paid_reversal_pending' AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state='paid_reversal_pending';`,
        new: `    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal')
      AND order_id IS NULL;
    UPDATE public.ticket_checkout_provider_attempts SET state='paid_reversed',
      reversed_at=COALESCE(reversed_at,now()),updated_at=now()
    WHERE checkout_session_id=v_refund.subject_id AND state IN ('paid_reversal_pending','terminal_failed');`,
      },
      {
        name: "a retried RSVP refund that succeeds clears a failed_terminal contribution",
        old: `      provider_attempt_state='paid_reversed',updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state='paid_reversal_pending';`,
        new: `      provider_attempt_state='paid_reversed',updated_at=now()
    WHERE id=v_refund.subject_id AND reversal_state IN ('paid_reversal_pending','failed_terminal');`,
      },
    ],
  },
];
