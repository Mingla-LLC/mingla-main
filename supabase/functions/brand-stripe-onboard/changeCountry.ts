/**
 * #4736 S4 — `change_country`: a brand owner changes the bank country until
 * details are submitted (Stripe->Stripe, Stripe->Paystack, Paystack->Stripe).
 *
 * Order (spec S4, OD-3):
 *   1. the live rule — the payment partner's account has nothing submitted,
 *      no charges or payouts enabled, and there is no local money movement
 *      (decideStripeCountryReplacement + hasLocalMoneyMovement);
 *   2. DELETE the unused account at the payment partner first; a refusal
 *      stops here (409, nothing local changes);
 *   3. issue_4736_change_payout_country_internal re-checks every local
 *      refusal under row locks (Paystack subaccount, active recipient,
 *      payouts row, revenue row, charges/payouts flags), detaches the row
 *      (the cache trigger clears brands.stripe_connect_id) and writes the
 *      country;
 *   4. an audit entry.
 * A brand with no attached account (Paystack with no subaccount, or nothing
 * started) skips 1 and 2.
 *
 * Pure orchestration over injected dependencies, so every branch is unit
 * tested (issue_4736_change_country.implementor.test.ts).
 */
import { decideStripeCountryReplacement } from "../_shared/stripeCountryReplacement.ts";

export interface ChangeCountryAccount {
  stripe_account_id: string;
  country: string | null;
  charges_enabled: boolean | null;
  payouts_enabled: boolean | null;
}

export interface LiveAccountState {
  details_submitted?: boolean | null;
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  deleted?: boolean | null;
}

export type RpcChangeResult =
  | { ok: true }
  | { ok: false; locked: boolean; detail: string | null; message: string };

export interface ChangeCountryDeps {
  readBrand: () => Promise<{ payout_country: string | null; paystack_subaccount_code: string | null } | null>;
  readAttachedAccount: () => Promise<ChangeCountryAccount | null>;
  retrieveAccount: (stripeAccountId: string) => Promise<LiveAccountState>;
  hasLocalMoneyMovement: (stripeAccountId: string) => Promise<boolean>;
  deleteAccount: (stripeAccountId: string) => Promise<unknown>;
  rpcChange: (country: string, deletedStripeAccountId: string | null) => Promise<RpcChangeResult>;
  audit: (action: string, before: Record<string, unknown>, after: Record<string, unknown>) => Promise<void>;
}

export interface ChangeCountryResult {
  status: number;
  body: Record<string, unknown>;
}

const COUNTRY = /^[A-Z]{2}$/;

/**
 * True when the payment partner says this account no longer exists (it was
 * deleted). UNCONFIRMED against the live API in test mode: a retrieve of a
 * deleted connected account is expected to fail with a not-found / no-access
 * error rather than return `{ deleted: true }`, so both are treated as gone.
 */
export function isGoneStripeAccount(errorOrState: unknown): boolean {
  if (typeof errorOrState !== "object" || errorOrState === null) return false;
  const e = errorOrState as {
    deleted?: unknown;
    code?: unknown;
    statusCode?: unknown;
    raw?: { code?: unknown };
    message?: unknown;
  };
  if (e.deleted === true) return true;
  const code = typeof e.code === "string" ? e.code : typeof e.raw?.code === "string" ? e.raw.code : "";
  if (code === "resource_missing" || code === "account_invalid") return true;
  if (e.statusCode === 404) return true;
  return typeof e.message === "string" && /no such account|does not exist/i.test(e.message);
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
  const locked = async (reason: string, extra: Record<string, unknown> = {}): Promise<ChangeCountryResult> => {
    await deps.audit(
      "stripe_connect.country_change_locked",
      { country: brand.payout_country, ...extra },
      { requested_country: country, reason },
    );
    return {
      status: 409,
      body: { error: "country_locked", reason, existing_country: brand.payout_country, requested_country: country },
    };
  };
  if (brand.paystack_subaccount_code !== null) return locked("details_submitted");

  const account = await deps.readAttachedAccount();
  let deletedId: string | null = null;
  if (account !== null) {
    let live: LiveAccountState;
    let gone = false;
    try {
      live = await deps.retrieveAccount(account.stripe_account_id);
      gone = isGoneStripeAccount(live);
    } catch (error) {
      if (!isGoneStripeAccount(error)) return locked("stripe_state_unknown");
      live = {};
      gone = true;
    }
    if (!gone) {
      let money: boolean;
      try {
        money = await deps.hasLocalMoneyMovement(account.stripe_account_id);
      } catch {
        return locked("stripe_state_unknown");
      }
      const decision = decideStripeCountryReplacement({
        details_submitted: live.details_submitted ?? null,
        charges_enabled: live.charges_enabled ?? account.charges_enabled,
        payouts_enabled: live.payouts_enabled ?? account.payouts_enabled,
        hasLocalMoneyMovement: money,
        stripeStateKnown: true,
      });
      if (!decision.replaceable) return locked(String(decision.reason));
      // OD-3: delete the unused account first; a refusal stops everything.
      let deleted: unknown;
      try {
        deleted = await deps.deleteAccount(account.stripe_account_id);
      } catch {
        return locked("stripe_delete_rejected");
      }
      if (!isGoneStripeAccount(deleted)) return locked("stripe_delete_rejected");
    }
    deletedId = account.stripe_account_id;
  }

  const result = await deps.rpcChange(country, deletedId);
  if (!result.ok) {
    if (deletedId !== null) {
      // The partner account is already gone; the row stays attached until the
      // next change or onboarding (the reuse check then makes a new account).
      console.error("[brand-stripe-onboard] change_country: deleted at the partner, local change refused", result.message);
    }
    if (result.locked) return locked(result.detail ?? "details_submitted");
    if (/payout_country_unsupported/.test(result.message)) {
      return { status: 400, body: { error: "validation_error", detail: "country_unsupported" } };
    }
    return { status: 500, body: { error: "internal_error" } };
  }
  await deps.audit(
    "stripe_connect.country_changed",
    { country: brand.payout_country, stripe_account_id: deletedId },
    { country, deleted_stripe_account: deletedId !== null },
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
        .select("payout_country, paystack_subaccount_code")
        .eq("id", brandId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    readAttachedAccount: async () => {
      const { data, error } = await supabase
        .from("stripe_connect_accounts")
        .select("stripe_account_id, country, charges_enabled, payouts_enabled")
        .eq("brand_id", brandId)
        .is("detached_at", null)
        .maybeSingle();
      if (error) throw error;
      return data?.stripe_account_id ? data : null;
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
