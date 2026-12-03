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

export async function wasDeletedByMingla(
  supabase: Client,
  brandId: string,
  stripeAccountId: string,
): Promise<boolean> {
  const { data: row, error } = await supabase
    .from("stripe_connect_accounts")
    .select("partner_deleted_at")
    .eq("brand_id", brandId)
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (error) throw error;
  if (row?.partner_deleted_at) return true;
  const { data: audit, error: auditError } = await supabase
    .from("audit_log")
    .select("id")
    .eq("brand_id", brandId)
    .eq("action", PARTNER_DELETED_AUDIT_ACTION)
    .eq("target_id", stripeAccountId)
    .limit(1);
  if (auditError) throw auditError;
  return Array.isArray(audit) && audit.length > 0;
}
