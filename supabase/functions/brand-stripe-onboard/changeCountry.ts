/**
 * #4736 S4 — `change_country`: a brand owner changes the bank country until
 * details are submitted (Stripe->Stripe, Stripe->Paystack, Paystack->Stripe).
 *
 * Order (spec S4, OD-3; rework 3):
 *   1. issue_4736_payout_country_change_precheck — EVERY local refusal (the
 *      same owner gate as the edge, Paystack subaccount / active recipient,
 *      payouts, paid card orders, revenue, account flags), read-only, BEFORE
 *      any partner call;
 *   2. the live rule at the payment partner (nothing submitted, no charges or
 *      payouts) and the local money check, on the gone path too;
 *   3. DELETE the unused account at the payment partner; a refusal stops here
 *      (503 try again, nothing local changes);
 *   4. issue_4736_change_payout_country_internal re-runs the refusals under
 *      row locks, detaches the row (the cache trigger clears
 *      brands.stripe_connect_id) and writes the country;
 *   5. an audit entry.
 * 409 = set for good (the app shows locked); 503 = nothing changed, try again;
 * 403 = not the brand owner.
 *
 * Pure orchestration over injected dependencies, so every branch is unit
 * tested (issue_4736_change_country.implementor.test.ts).
 */
import { decideStripeCountryReplacement } from "../_shared/stripeCountryReplacement.ts";

export interface LiveAccountState {
  details_submitted?: boolean | null;
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  deleted?: boolean | null;
}

export type RpcChangeResult =
  | { ok: true }
  | { ok: false; locked: boolean; detail: string | null; message: string };

export interface PrecheckResult {
  ok: boolean;
  reason: string | null;
  attached_stripe_account_id: string | null;
  /** #4736 rework 4 — Mingla already deleted this account at the partner. */
  attached_partner_deleted?: boolean;
}

export interface ChangeCountryDeps {
  readBrand: () => Promise<{ payout_country: string | null } | null>;
  /** issue_4736_payout_country_change_precheck: every local refusal, read-only. */
  precheck: (country: string) => Promise<PrecheckResult>;
  retrieveAccount: (stripeAccountId: string) => Promise<LiveAccountState>;
  hasLocalMoneyMovement: (stripeAccountId: string) => Promise<boolean>;
  deleteAccount: (stripeAccountId: string) => Promise<unknown>;
  /**
   * #4736 rework 4 (P1-2) — local proof that WE deleted this account at the
   * partner (partner_deleted_at, or our audited delete). The partner answers
   * such a read with 403 account_invalid, which alone proves nothing.
   */
  deletedByUs: (stripeAccountId: string) => Promise<boolean>;
  /** Records our delete (audit + partner_deleted_at) right after the partner confirms it. */
  recordDeleted: (stripeAccountId: string) => Promise<void>;
  rpcChange: (country: string, deletedStripeAccountId: string | null) => Promise<RpcChangeResult>;
  audit: (action: string, before: Record<string, unknown>, after: Record<string, unknown>) => Promise<void>;
}

export interface ChangeCountryResult {
  status: number;
  body: Record<string, unknown>;
}

const COUNTRY = /^[A-Z]{2}$/;

/**
 * True ONLY when the payment partner itself says the account is gone: the
 * delete/retrieve object carries `deleted: true`, or the error code is
 * `resource_missing`. Anything else (`account_invalid`, a 404 without that
 * code, free-text "does not exist") is NOT proof — it is treated as an
 * unknown state (review finding 3). UNCONFIRMED in test mode: which of the
 * two shapes a retrieve of a deleted connected account returns.
 */
export function isGoneStripeAccount(errorOrState: unknown): boolean {
  if (typeof errorOrState !== "object" || errorOrState === null) return false;
  const e = errorOrState as { deleted?: unknown; code?: unknown; raw?: { code?: unknown } };
  if (e.deleted === true) return true;
  const code = typeof e.code === "string" ? e.code : typeof e.raw?.code === "string" ? e.raw.code : "";
  return code === "resource_missing";
}

/**
 * Reasons that mean "set for good" (409, the app shows the locked state)
 * versus "nothing changed, try again" (503, review finding 2).
 */
/** The audit action that proves Mingla deleted an account at the partner. */
export const PARTNER_DELETED_AUDIT_ACTION = "stripe_connect.partner_account_deleted";

const LOCK_REASONS = new Set([
  "details_submitted",
  "charges_enabled",
  "payouts_enabled",
  "local_money_movement",
  "payment_account_exists",
]);

type Assessment =
  | { kind: "ok"; attached: string | null; gone: boolean }
  | { kind: "refused"; reason: string };

/**
 * #4736 rework 4 — the ONE rule for "can the bank country still change",
 * shared by the app's question (`country_change_status`) and the change
 * itself: every local refusal (pre-check), then — for an attached account
 * Mingla has not already deleted — the partner's own facts (details
 * submitted, charges, payouts), and the local money check on every path.
 * Never deletes anything. Not gated on the setup state (`action_needed`
 * only means the partner still wants information).
 */
export async function assessCountryChange(deps: ChangeCountryDeps, country: string): Promise<Assessment> {
  let pre: PrecheckResult;
  try {
    pre = await deps.precheck(country);
  } catch {
    return { kind: "refused", reason: "precheck_failed" };
  }
  if (!pre.ok) return { kind: "refused", reason: pre.reason ?? "details_submitted" };
  const attached = pre.attached_stripe_account_id;
  if (attached === null) return { kind: "ok", attached: null, gone: false };

  let gone = pre.attached_partner_deleted === true;
  let live: LiveAccountState = {};
  if (!gone) {
    try {
      gone = await deps.deletedByUs(attached);
    } catch {
      return { kind: "refused", reason: "stripe_state_unknown" };
    }
  }
  if (!gone) {
    try {
      live = await deps.retrieveAccount(attached);
      gone = isGoneStripeAccount(live);
    } catch (error) {
      // A bare account_invalid on an account WE did not delete stays unknown.
      if (!isGoneStripeAccount(error)) return { kind: "refused", reason: "stripe_state_unknown" };
      gone = true;
    }
  }
  // The money check runs on BOTH paths (gone or not): local truth.
  let money: boolean;
  try {
    money = await deps.hasLocalMoneyMovement(attached);
  } catch {
    return { kind: "refused", reason: "stripe_state_unknown" };
  }
  if (money) return { kind: "refused", reason: "local_money_movement" };
  if (!gone) {
    const decision = decideStripeCountryReplacement({
      details_submitted: live.details_submitted ?? null,
      charges_enabled: live.charges_enabled ?? null,
      payouts_enabled: live.payouts_enabled ?? null,
      hasLocalMoneyMovement: false,
      stripeStateKnown: true,
    });
    if (!decision.replaceable) return { kind: "refused", reason: String(decision.reason) };
  }
  return { kind: "ok", attached, gone };
}

/** `country_change_status`: what the app shows (Change, locked, or nothing). */
export async function countryChangeStatus(deps: ChangeCountryDeps): Promise<ChangeCountryResult> {
  const brand = await deps.readBrand();
  if (brand === null) {
    return { status: 400, body: { error: "validation_error", detail: "brand_not_found" } };
  }
  if (brand.payout_country === null) return { status: 200, body: { changeable: true, reason: null } };
  const a = await assessCountryChange(deps, brand.payout_country);
  if (a.kind === "ok") return { status: 200, body: { changeable: true, reason: null } };
  // Only a real lock says false; a temporary failure says "unknown" (null).
  return {
    status: 200,
    body: { changeable: LOCK_REASONS.has(a.reason) || a.reason === "forbidden" ? false : null, reason: a.reason },
  };
}

export async function changePayoutCountry(
  deps: ChangeCountryDeps,
  input: { country: unknown },
): Promise<ChangeCountryResult> {
  const country = typeof input.country === "string" ? input.country.trim().toUpperCase() : "";
  if (!COUNTRY.test(country)) {
    return { status: 400, body: { error: "validation_error", detail: "country_invalid" } };
  }
  const brand = await deps.readBrand();
  if (brand === null) {
    return { status: 400, body: { error: "validation_error", detail: "brand_not_found" } };
  }
  if (brand.payout_country === country) {
    return { status: 200, body: { payout_country: country, changed: false } };
  }
  const refuse = async (reason: string): Promise<ChangeCountryResult> => {
    const permanent = LOCK_REASONS.has(reason);
    await deps.audit(
      permanent ? "stripe_connect.country_change_locked" : "stripe_connect.country_change_retry",
      { country: brand.payout_country },
      { requested_country: country, reason },
    );
    if (reason === "forbidden") {
      return { status: 403, body: { error: "forbidden", detail: "permission_denied" } };
    }
    if (reason === "country_unsupported") {
      return { status: 400, body: { error: "validation_error", detail: "country_unsupported" } };
    }
    return permanent
      ? {
        status: 409,
        body: { error: "country_locked", reason, existing_country: brand.payout_country, requested_country: country },
      }
      : { status: 503, body: { error: "try_again", reason, requested_country: country } };
  };

  // 1–2. Every local refusal BEFORE any partner call, then the live rule.
  const a = await assessCountryChange(deps, country);
  if (a.kind === "refused") return refuse(a.reason);
  const attached = a.attached;

  // 3. OD-3: delete the unused account at the partner, then record it locally
  //    at once, so a later read (403 account_invalid) is never needed.
  if (attached !== null && !a.gone) {
    let deleted: unknown;
    try {
      deleted = await deps.deleteAccount(attached);
    } catch {
      return refuse("stripe_delete_rejected");
    }
    if (!isGoneStripeAccount(deleted)) return refuse("stripe_delete_rejected");
    try {
      await deps.recordDeleted(attached);
    } catch (error) {
      // The change RPC below records it too; only a failure of both leaves
      // the audit entry as the proof.
      console.error("[brand-stripe-onboard] change_country: recording the partner delete failed", error);
    }
  }

  // 4. The locked RPC re-runs the same refusals under row locks.
  const result = await deps.rpcChange(country, attached);
  if (!result.ok) {
    if (attached !== null) {
      // Only a race between the pre-check and the lock can land here. The
      // partner account is gone and recorded as ours (partner_deleted_at /
      // audit), so a retry skips the read and the delete and the RPC detaches
      // the row. It answers "try again", never "locked".
      console.error("[brand-stripe-onboard] change_country: local change refused after the partner delete", result.message);
      await deps.audit(
        "stripe_connect.country_change_after_delete_refused",
        { country: brand.payout_country, stripe_account_id: attached },
        { requested_country: country, message: result.locked ? (result.detail ?? "locked") : "error" },
      );
      return { status: 503, body: { error: "try_again", reason: "local_change_pending", requested_country: country } };
    }
    if (result.locked) return refuse(result.detail ?? "details_submitted");
    if (/payout_country_unsupported/.test(result.message)) return refuse("country_unsupported");
    if (/forbidden/.test(result.message)) return refuse("forbidden");
    return { status: 500, body: { error: "internal_error" } };
  }
  await deps.audit(
    "stripe_connect.country_changed",
    { country: brand.payout_country, stripe_account_id: attached },
    { country, deleted_stripe_account: attached !== null },
  );
  return { status: 200, body: { payout_country: country, changed: true } };
}

/** The live dependencies (service-role Supabase client + partner calls). */
export function buildChangeCountryDeps(input: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  brandId: string;
  userId: string;
  retrieveAccount: ChangeCountryDeps["retrieveAccount"];
  hasLocalMoneyMovement: ChangeCountryDeps["hasLocalMoneyMovement"];
  deleteAccount: ChangeCountryDeps["deleteAccount"];
  writeAudit: (row: {
    user_id: string;
    brand_id: string;
    action: string;
    target_type: string;
    target_id: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  }) => Promise<void>;
}): ChangeCountryDeps {
  const { supabase, brandId, userId } = input;
  return {
    readBrand: async () => {
      const { data, error } = await supabase
        .from("brands")
        .select("payout_country")
        .eq("id", brandId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    precheck: async (country) => {
      const { data, error } = await supabase.rpc("issue_4736_payout_country_change_precheck", {
        p_brand_id: brandId,
        p_user_id: userId,
        p_country: country,
      });
      if (error) throw error;
      const r = (data ?? {}) as Record<string, unknown>;
      return {
        ok: r.ok === true,
        reason: typeof r.reason === "string" ? r.reason : null,
        attached_stripe_account_id: typeof r.attached_stripe_account_id === "string" ? r.attached_stripe_account_id : null,
        attached_partner_deleted: r.attached_partner_deleted === true,
      };
    },
    deletedByUs: async (stripeAccountId) => {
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
    },
    recordDeleted: async (stripeAccountId) => {
      await input.writeAudit({
        user_id: userId,
        brand_id: brandId,
        action: PARTNER_DELETED_AUDIT_ACTION,
        target_type: "stripe_connect_account",
        target_id: stripeAccountId,
        before: {},
        after: { deleted_at_partner: true },
      });
      const { error } = await supabase.rpc("issue_4736_record_partner_account_deleted", {
        p_brand_id: brandId,
        p_stripe_account_id: stripeAccountId,
      });
      if (error) throw error;
    },
    retrieveAccount: input.retrieveAccount,
    hasLocalMoneyMovement: input.hasLocalMoneyMovement,
    deleteAccount: input.deleteAccount,
    rpcChange: async (country, deletedId) => {
      const { error } = await supabase.rpc("issue_4736_change_payout_country_internal", {
        p_brand_id: brandId,
        p_user_id: userId,
        p_country: country,
        p_deleted_stripe_account_id: deletedId,
      });
      if (!error) return { ok: true };
      const message = String(error.message ?? "");
      return {
        ok: false,
        locked: message.includes("payout_country_locked"),
        detail: typeof error.details === "string" && error.details.length > 0 ? error.details : null,
        message,
      };
    },
    audit: (action, before, after) =>
      input.writeAudit({
        user_id: userId,
        brand_id: brandId,
        action,
        target_type: "brand",
        target_id: brandId,
        before,
        after,
      }),
  };
}
