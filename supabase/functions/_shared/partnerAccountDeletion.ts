/**
 * #4736 — local proof that MINGLA deleted a connected account at the payment
 * partner. The partner answers a read of an account we deleted with 403
 * account_invalid (seen in test mode), which alone proves nothing, so the
 * proof is ours: stripe_connect_accounts.partner_deleted_at (set by
 * issue_4736_record_partner_account_deleted) or this audit action.
 *
 * Written by brand-stripe-onboard change_country and by brand-stripe-detach
 * when the partner confirms `deleted: true`. Read before any reuse: a row
 * deleted by us is never revived; any other detached row keeps the same-
 * country reactivation (a disconnect the partner refused leaves a live,
 * verified account).
 */
export const PARTNER_DELETED_AUDIT_ACTION = "stripe_connect.partner_account_deleted";

// deno-lint-ignore no-explicit-any
type Client = any;

/**
 * #4736 rework 7 (P1-A) — the ONE rule for the row mark: it counts only when
 * it is about the row's CURRENT account. The brand has one row, reused for a
 * new account on reconnect; a mark about the old, deleted account must never
 * make the new, live one look deleted. (SQL twin: issue_4736_sca_deleted_by_mingla;
 * a trigger also clears the mark whenever a new stripe_account_id is written.)
 */
export function rowMarkedDeletedByMingla(row: {
  stripe_account_id?: string | null;
  partner_deleted_at?: string | null;
  partner_deleted_account_id?: string | null;
} | null | undefined): boolean {
  if (!row || !row.partner_deleted_at || !row.stripe_account_id) return false;
  return row.partner_deleted_account_id === row.stripe_account_id;
}

/**
 * Main's disconnect (before #4736) wrote only "stripe_connect.detach_completed"
 * after a partner delete that did not throw. It counts as proof ONLY when the
 * row was attached at that moment (`before.detached_at` null): an entry with a
 * detached_at value is a repeat (no-op) detach that never called the partner.
 */
export const LEGACY_DETACH_COMPLETED_ACTION = "stripe_connect.detach_completed";

/** Pure: does this audit row prove Mingla deleted the account at the partner? */
export function auditRowProvesPartnerDelete(row: { action?: unknown; before?: unknown }): boolean {
  if (row.action === PARTNER_DELETED_AUDIT_ACTION) return true;
  if (row.action !== LEGACY_DETACH_COMPLETED_ACTION) return false;
  const before = typeof row.before === "object" && row.before !== null
    ? row.before as Record<string, unknown>
    : null;
  return before !== null && (before.detached_at === null || before.detached_at === undefined) &&
    Object.prototype.hasOwnProperty.call(before, "detached_at");
}

export async function wasDeletedByMingla(
  supabase: Client,
  brandId: string,
  stripeAccountId: string,
): Promise<boolean> {
  const { data: row, error } = await supabase
    .from("stripe_connect_accounts")
    .select("stripe_account_id, partner_deleted_at, partner_deleted_account_id")
    .eq("brand_id", brandId)
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (error) throw error;
  if (rowMarkedDeletedByMingla(row)) return true;
  const { data: audit, error: auditError } = await supabase
    .from("audit_log")
    .select("action, before")
    .eq("brand_id", brandId)
    .eq("target_id", stripeAccountId)
    .in("action", [PARTNER_DELETED_AUDIT_ACTION, LEGACY_DETACH_COMPLETED_ACTION])
    .limit(50);
  if (auditError) throw auditError;
  return Array.isArray(audit) && audit.some((r: { action?: unknown; before?: unknown }) => auditRowProvesPartnerDelete(r));
}

/**
 * #4736 pass 6 — brand-stripe-detach's partner delete, with the partner and
 * the two writes injected so the behaviour is tested:
 *   - the partner answered deleted:true → the audit entry AND the local
 *     record (issue_4736_record_partner_account_deleted) are written;
 *   - the delete threw, or came back without deleted:true → neither is written
 *     (that account may still be live and is revived on reconnect).
 * If BOTH writes fail after a confirmed delete, the brand has a deleted
 * account and no local proof: that is reported to error tracking (Sentry,
 * via `report`) and the ops log, never silent. The detach itself still
 * completes (the row is detached either way); a later same-country reconnect
 * then sees an unknown account and answers 502 rather than reviving it.
 */
export interface PartnerDeleteOutcome {
  attempted: boolean;
  confirmedDeleted: boolean;
  error: string | null;
  recorded: { audit: boolean; record: boolean };
}

export async function deletePartnerAccountAndRecord(input: {
  del: () => Promise<unknown>;
  audit: () => Promise<void>;
  record: () => Promise<void>;
  report: (message: string, detail: Record<string, unknown>) => void;
}): Promise<PartnerDeleteOutcome> {
  let deleted: unknown;
  try {
    deleted = await input.del();
  } catch (err) {
    return {
      attempted: true,
      confirmedDeleted: false,
      error: err instanceof Error ? err.message : String(err),
      recorded: { audit: false, record: false },
    };
  }
  const confirmedDeleted = (deleted as { deleted?: unknown } | null)?.deleted === true;
  if (!confirmedDeleted) {
    return { attempted: true, confirmedDeleted: false, error: null, recorded: { audit: false, record: false } };
  }
  let audit = true;
  let record = true;
  try {
    await input.audit();
  } catch (err) {
    audit = false;
    console.error("[partnerAccountDeletion] audit write failed after a confirmed partner delete", err);
  }
  try {
    await input.record();
  } catch (err) {
    record = false;
    console.error("[partnerAccountDeletion] local record failed after a confirmed partner delete", err);
  }
  if (!audit && !record) {
    input.report("partner_delete_unrecorded", { audit_failed: true, record_failed: true });
  }
  return { attempted: true, confirmedDeleted: true, error: null, recorded: { audit, record } };
}
