/**
 * #4389 — brand setup with the minimum information (Host side).
 *
 * One reader and the writes behind the 4-step setup (F1 name → F2 bank
 * country → F3 get paid → F4 done). "Setup finished" is ONLY the server's
 * `brand_readiness(brand_setup)` with nothing blocking
 * (I-4389-SETUP-DONE-IS-SERVER); this module never recomputes it, it only
 * picks the step to show from the server's 4 items.
 *
 * Supabase is imported lazily (same boot-path boundary as
 * brandReadinessService).
 */

// #3355 keeps the readiness reader off the boot chunk (this module is reached
// statically from the setup route): types only here, the parser is loaded with
// the first read.
import { awaitSessionAttached } from "../utils/authReadyGate";

export * from "./brandSetupCore";
import {
  BrandSetupError,
  type BrandSetupChecklist,
  type BrandSetupErrorCode,
  type BrandSetupFacts,
} from "./brandSetupCore";
import type { BrandReadiness } from "./brandReadinessService";

// ── Parsers, error classification, slug (this service's alone) ─────────────

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export function parseBrandSetupFacts(raw: unknown): BrandSetupFacts {
  const s = isObject(raw) ? raw : {};
  const stripe = s.stripe_state;
  return {
    payoutCountry: optStr(s.payout_country),
    currency: optStr(s.currency),
    provider: s.provider === "paystack" ? "paystack" : "stripe",
    market: s.market === true,
    terms: s.terms === true,
    details: s.details === true,
    // #4389 P8 rework — server key `bank_connected`. A body from before
    // 20280808004389 has no key; there Paystack `details` meant a bank.
    bankConnected: typeof s.bank_connected === "boolean" ? s.bank_connected : s.details === true,
    stripeState:
      stripe === "started" || stripe === "submitted" || stripe === "action_needed" ? stripe : "none",
    waitingFor: optStr(s.waiting_for),
    complete: s.complete === true,
    freeOnlyAt: optStr(s.free_only_at),
    paymentsSetupStartedAt: optStr(s.payments_setup_started_at),
    published: s.published === true,
    isDraft: s.is_draft === true,
  };
}

export function parseBrandSetupChecklist(
  raw: unknown,
  parseBrandReadiness: (raw: unknown) => BrandReadiness,
): BrandSetupChecklist {
  const readiness = parseBrandReadiness(raw);
  const facts = parseBrandSetupFacts(isObject(raw) ? raw.setup : null);
  const doneCount = readiness.items.filter(
    (i) => i.state === "verified" || i.state === "not_applicable",
  ).length;
  return { readiness, facts, doneCount };
}

const KNOWN_CODES: readonly BrandSetupErrorCode[] = [
  "draft_exists",
  "slug_taken",
  "brand_not_found",
  "forbidden",
  "requires_owner",
  "payout_country_locked",
  "payout_country_unsupported",
  "payout_country_required",
  "terms_required",
  "invalid_address",
  "address_country_mismatch",
];

export function classifySetupError(error: { message?: string; code?: string } | null | undefined): BrandSetupError {
  const message = error?.message ?? "";
  // #4579 — the database refuses a payout-settings change by anyone but the owner.
  if (message.includes("payout_settings_owner_only")) return new BrandSetupError("forbidden", message);
  const code = KNOWN_CODES.find((c) => message.includes(c));
  if (code) return new BrandSetupError(code, message);
  if (/network|fetch|Failed to fetch|timeout/i.test(message)) {
    return new BrandSetupError("network", message);
  }
  return new BrandSetupError("unknown", message || "brand setup failed");
}


export function slugForBrandName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

// ── Reads ───────────────────────────────────────────────────────────────────

export async function fetchBrandSetupChecklist(brandId: string): Promise<BrandSetupChecklist> {
  const { supabase } = await import("./supabase");
  const { data, error } = await supabase.rpc("brand_readiness", {
    p_brand_id: brandId,
    p_action: "brand_setup",
  });
  if (error) throw classifySetupError(error);
  const { parseBrandReadiness } = await import("./brandReadinessService");
  return parseBrandSetupChecklist(data, parseBrandReadiness);
}

// ── Writes ──────────────────────────────────────────────────────────────────

export interface CreateSetupBrandResult {
  brandId: string;
  created: boolean;
}

/**
 * F1 Continue. Idempotent on `brandId` (same id twice = one brand). A host
 * with a brand already in setup gets `draft_exists` with that brand (N1).
 */
export async function createSetupBrand(input: {
  brandId: string;
  name: string;
  partnerSetup?: boolean;
}): Promise<CreateSetupBrandResult> {
  const { supabase } = await import("./supabase");
  // META-ORCH-1232 (C2) — the brand write never goes out before a real access
  // token is attached (a fresh signup flips isAuthReady a beat early, and an
  // anon insert is refused by RLS). Cap elapsed → AuthNotReadyError, which F1
  // shows as its own retryable message.
  await awaitSessionAttached(() => supabase.auth.getSession());
  const base = slugForBrandName(input.name) || "brand";
  // A taken slug retries with a short suffix; the id keeps it one brand.
  for (let attempt = 0; attempt < 3; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 54)}-${input.brandId.slice(0, 4 + attempt)}`;
    const { data, error } = await supabase.rpc("biz_create_setup_brand", {
      p_brand_id: input.brandId,
      p_name: input.name.trim(),
      p_slug: slug,
      p_partner_setup: input.partnerSetup === true,
    });
    if (error) throw classifySetupError(error);
    const result = isObject(data) ? data : {};
    if (result.ok === true) {
      return { brandId: String(result.brand_id), created: result.created === true };
    }
    if (result.error === "draft_exists") {
      throw new BrandSetupError("draft_exists", "draft_exists", {
        brandId: result.brand_id,
        brandName: result.brand_name,
      });
    }
    if (result.error !== "slug_taken") throw new BrandSetupError("unknown", String(result.error ?? "unknown"));
  }
  throw new BrandSetupError("slug_taken", "slug_taken");
}

export interface PayoutCountrySaved {
  payoutCountry: string;
  currency: string;
  provider: "stripe" | "paystack";
}

/** F2 Continue: one write; Nigeria then stamps the payout hold. */
export async function setBrandPayoutCountry(
  brandId: string,
  country: string,
): Promise<PayoutCountrySaved> {
  const { supabase } = await import("./supabase");
  // META-ORCH-1232 (C2) — same write gate as F1 create.
  await awaitSessionAttached(() => supabase.auth.getSession());
  const { data, error } = await supabase.rpc("biz_set_brand_payout_country", {
    p_brand_id: brandId,
    p_country: country,
  });
  if (error) throw classifySetupError(error);
  const saved = isObject(data) ? data : {};
  const provider = saved.payment_provider === "paystack" ? "paystack" : "stripe";
  if (provider === "paystack") {
    const { error: holdError } = await supabase.functions.invoke("brand-paystack-onboard", {
      body: { action: "select_provider", brand_id: brandId },
    });
    if (holdError) throw classifySetupError(holdError);
  }
  return {
    payoutCountry: String(saved.payout_country ?? country),
    currency: String(saved.default_currency ?? ""),
    provider,
  };
}

/** Before any payment-partner step (Paystack bank form). Stripe calls it on the server. */
export async function beginPaymentsSetup(brandId: string): Promise<void> {
  const { supabase } = await import("./supabase");
  const { error } = await supabase.rpc("biz_begin_payments_setup", { p_brand_id: brandId });
  if (error) throw classifySetupError(error);
}

/** K1 "Free events only for now". */
export async function markBrandSetupFreeOnly(brandId: string): Promise<void> {
  const { supabase } = await import("./supabase");
  const { error } = await supabase.rpc("biz_mark_brand_setup_free_only", { p_brand_id: brandId });
  if (error) throw classifySetupError(error);
}

export interface StripeSetupStatus {
  state: "submitted" | "action_needed" | "not_started";
  due: string[];
}

/** F4: a live read (never waits on the webhook, R-5). */
export async function refreshStripeSetupStatus(brandId: string): Promise<StripeSetupStatus> {
  const { supabase } = await import("./supabase");
  const { data, error } = await supabase.functions.invoke("brand-stripe-onboard", {
    body: { action: "refresh_status", brand_id: brandId },
  });
  if (error) throw classifySetupError(error);
  const r = isObject(data) ? data : {};
  const state = r.state === "submitted" || r.state === "action_needed" ? r.state : "not_started";
  return {
    state,
    due: Array.isArray(r.due) ? r.due.filter((d): d is string => typeof d === "string") : [],
  };
}

/**
 * #4736 S4 — change the bank country before details are submitted
 * (brand-stripe-onboard `change_country`, owner only). The server deletes the
 * unused payment account first and refuses (409) once anything was submitted.
 *   changed — the new country is saved;
 *   refused — the country is set for good (details submitted / money moved);
 *   forbidden — the signed-in person is not a brand owner (403);
 *   offline — nothing changed (no connection, a temporary 503 from the
 *             payment partner or a server error): Try again.
 */
export type PayoutCountryChangeOutcome = "changed" | "refused" | "forbidden" | "offline";

export async function changeBrandPayoutCountry(
  brandId: string,
  country: string,
): Promise<PayoutCountryChangeOutcome> {
  const { supabase } = await import("./supabase");
  const { error } = await supabase.functions.invoke("brand-stripe-onboard", {
    body: { action: "change_country", brand_id: brandId, country },
  });
  if (!error) return "changed";
  const status = (error as { context?: { status?: unknown } }).context?.status;
  // #4736 rework 3 — only 409 is "set for good"; 503 (temporary) is Try again.
  if (status === 409) return "refused";
  if (status === 403) return "forbidden";
  console.warn("[brandSetupService] change_country failed", { status: typeof status === "number" ? status : null });
  return "offline";
}

/**
 * #4736 rework 4 (P1-1) — the server's one rule for "can the bank country
 * still change" (brand-stripe-onboard `country_change_status`: every local
 * refusal plus the partner's own "details submitted"). The app never guesses
 * it from the setup state.
 *   true  — Change is offered;
 *   false — set for good (reason says why) or not a brand owner ("forbidden");
 *   null  — could not be checked right now (Change stays offered; the change
 *           itself is checked again).
 */
export interface BankCountryChangeStatus {
  changeable: boolean | null;
  reason: string | null;
}

export async function fetchBankCountryChangeStatus(brandId: string): Promise<BankCountryChangeStatus> {
  const { supabase } = await import("./supabase");
  const { data, error } = await supabase.functions.invoke("brand-stripe-onboard", {
    body: { action: "country_change_status", brand_id: brandId },
  });
  if (error) {
    const status = (error as { context?: { status?: unknown } }).context?.status;
    if (status === 403) return { changeable: false, reason: "forbidden" };
    return { changeable: null, reason: "unknown" };
  }
  const r = isObject(data) ? data : {};
  return {
    changeable: typeof r.changeable === "boolean" ? r.changeable : null,
    reason: typeof r.reason === "string" ? r.reason : null,
  };
}

export interface TapLocationAddressInput {
  line1: string;
  line2?: string | null;
  city: string;
  state?: string | null;
  postalCode?: string | null;
  country: string;
}

/** T1 (fallback only). */
export async function setTapLocationAddress(
  brandId: string,
  address: TapLocationAddressInput,
): Promise<void> {
  const { supabase } = await import("./supabase");
  const { error } = await supabase.rpc("biz_set_tap_location_address", {
    p_brand_id: brandId,
    p_address: {
      line1: address.line1,
      line2: address.line2 ?? null,
      city: address.city,
      state: address.state ?? null,
      postal_code: address.postalCode ?? null,
      country: address.country,
    },
  });
  if (error) throw classifySetupError(error);
}

// ── Delete / discard (one core: the brand-delete edge function) ────────────

export interface BrandDeletionPreview {
  blockers: Array<{ code: string; count?: number }>;
  isDraft: boolean;
  providers: { stripe: boolean; paystack: boolean };
}

export async function fetchBrandDeletionPreview(brandId: string): Promise<BrandDeletionPreview> {
  const { supabase } = await import("./supabase");
  const { data, error } = await supabase.rpc("biz_brand_deletion_blockers", { p_brand_id: brandId });
  if (error) throw classifySetupError(error);
  const r = isObject(data) ? data : {};
  const providers = isObject(r.providers) ? r.providers : {};
  return {
    blockers: Array.isArray(r.blockers) ? (r.blockers as BrandDeletionPreview["blockers"]) : [],
    isDraft: r.is_draft === true,
    providers: { stripe: providers.stripe === true, paystack: providers.paystack === true },
  };
}

export type BrandDeleteOutcome =
  | { ok: true; stripe: "closed" | "none"; paystack: "switched_off" | "none" }
  | { ok: false; error: "delete_blocked"; blockers: Array<{ code: string; count?: number }> }
  | { ok: false; error: "payment_account_close_refused"; reasonCode: string }
  | { ok: false; error: "not_a_draft" | "confirm_name_mismatch" | "forbidden" };

type BrandDeleteInvokeResult = { data: unknown; error: unknown };

const brandDeleteHttpError = (
  name: string,
  message: string,
  response: Response,
): Error => Object.assign(new Error(message), { name, context: response });

/**
 * #4572 — send brand-delete with the token AuthContext already holds. This
 * bypasses supabase-js's pre-network getSession lock entirely: the request is
 * either issued at once or the caller gets the explicit auth-not-ready reason.
 * The service stays in the setup chunk instead of hoisting the video lane's
 * larger edge client into the shared web boot bundle.
 */
/**
 * #4736 — the reason shown when no signed-in token could be found for a
 * delete. It is truthful (the request was never sent) and retryable.
 */
export const BRAND_DELETE_AUTH_NOT_READY_MESSAGE =
  "We couldn't confirm you're signed in. Nothing was deleted. Try again.";

/** #4736 — how long a delete waits on the auth client for a session token. */
export const BRAND_DELETE_SESSION_TIMEOUT_MS = 2_000;

/** The session's access token, or null when none arrives within `ms`. */
async function sessionTokenWithin(
  auth: { getSession: () => Promise<{ data: { session: { access_token?: string | null } | null } }> },
  ms: number,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([
      auth.getSession().then(({ data }) => data.session?.access_token ?? null),
      timedOut,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function invokeBrandDeleteRequest(
  body: Record<string, unknown>,
  accessToken: string | null,
): Promise<BrandDeleteInvokeResult> {
  const { laneEdgeEndpoint, supabase, supabaseFetch } = await import("./supabase");
  if (laneEdgeEndpoint === null || laneEdgeEndpoint === undefined) {
    return await supabase.functions.invoke("brand-delete", { body });
  }
  // #4736 — the caller passes AuthContext's token (one auth instance, rule 11).
  // When it has none at this instant, ask the same Supabase auth client, for
  // at most BRAND_DELETE_SESSION_TIMEOUT_MS, before giving up; only a real
  // timeout or a missing session ends here, and then the host is told plainly
  // nothing was deleted. (Read here, not through the video lane's edge client,
  // which would hoist that client into the web boot chunk.)
  let token = accessToken !== null && accessToken.length > 0 ? accessToken : null;
  if (token === null) {
    try {
      token = await sessionTokenWithin(supabase.auth, BRAND_DELETE_SESSION_TIMEOUT_MS);
    } catch {
      token = null;
    }
  }
  if (typeof token !== "string" || token.length === 0) {
    throw Object.assign(new Error(BRAND_DELETE_AUTH_NOT_READY_MESSAGE), {
      name: "BusinessAuthNotReadyError",
    });
  }
  let response: Response;
  try {
    response = await supabaseFetch(`${laneEdgeEndpoint.functionsUrl}/brand-delete`, {
      method: "POST",
      headers: {
        ...laneEdgeEndpoint.headers,
        "Content-Type": "application/json",
        apikey: laneEdgeEndpoint.anonKey,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  } catch (fetchError) {
    return {
      data: null,
      error: Object.assign(
        new Error("Failed to send a request to the Edge Function"),
        { name: "FunctionsFetchError", context: fetchError },
      ),
    };
  }
  if (response.headers.get("x-relay-error") === "true") {
    return {
      data: null,
      error: brandDeleteHttpError(
        "FunctionsRelayError",
        "Relay Error invoking the Edge Function",
        response,
      ),
    };
  }
  if (!response.ok) {
    return {
      data: null,
      error: brandDeleteHttpError(
        "FunctionsHttpError",
        "Edge Function returned a non-2xx status code",
        response,
      ),
    };
  }
  const contentType = (response.headers.get("Content-Type") ?? "text/plain")
    .split(";")[0]
    .trim();
  const data = contentType === "application/json"
    ? await response.json()
    : await response.text();
  return { data, error: null };
}

async function invokeBrandDelete(
  body: Record<string, unknown>,
  accessToken: string | null = null,
): Promise<BrandDeleteOutcome> {
  // #4572 — the raw functions client waits on auth.getSession() before it
  // sends anything. In a busy multi-tab Host session that can fail or remain
  // queued before a `brand-delete` request exists, which made Discard appear
  // to fail mysteriously. Send with the already-attached token so no auth-lock
  // acquisition exists in front of this request.
  const { data, error } = await invokeBrandDeleteRequest(body, accessToken);
  if (error) {
    let payload: Json = {};
    let httpStatus: number | null = null;
    try {
      const ctx = (error as {
        context?: { status?: unknown; clone?: () => { json: () => Promise<unknown> } };
      }).context;
      if (typeof ctx?.status === "number") httpStatus = ctx.status;
      const parsed = ctx?.clone ? await ctx.clone().json() : null;
      if (isObject(parsed)) payload = parsed;
    } catch {
      payload = {};
    }
    switch (payload.error) {
      case "delete_blocked":
        return {
          ok: false,
          error: "delete_blocked",
          blockers: Array.isArray(payload.blockers) ? payload.blockers as Array<{ code: string }> : [],
        };
      case "payment_account_close_refused":
        return { ok: false, error: "payment_account_close_refused", reasonCode: String(payload.reason_code ?? "unknown") };
      case "not_a_draft":
      case "confirm_name_mismatch":
      case "forbidden":
        return { ok: false, error: payload.error };
      default: {
        // #1835 — never let a non-Error (or a code-less Error) escape the delete.
        const { normalizeSupabaseError } = await import("../utils/supabaseErrorMessage");
        const normalized = normalizeSupabaseError(error, "brand-delete rejected") as Error & { status?: number };
        if (httpStatus !== null) normalized.status = httpStatus;
        throw normalized;
      }
    }
  }
  const r = isObject(data) ? data : {};
  if (r.ok !== true) {
    throw new BrandSetupError("unknown", "brand-delete returned an invalid response");
  }
  return {
    ok: true,
    stripe: r.stripe === "closed" ? "closed" : "none",
    paystack: r.paystack === "switched_off" ? "switched_off" : "none",
  };
}

/**
 * #4736 — the typed-name delete. `accessToken` is AuthContext's session token,
 * passed down by `useSoftDeleteBrand`; before #4736 it was never passed, so
 * every production build refused to send the request (MINGLA-BUSINESS-4J).
 */
export function deleteBrandClosingPayments(
  brandId: string,
  confirmName: string,
  accessToken: string | null,
): Promise<BrandDeleteOutcome> {
  return invokeBrandDelete({ brand_id: brandId, confirm_name: confirmName }, accessToken);
}

/** N1 "Discard and start new" (S-12): owner only, no name typing. */
export function discardDraftBrand(
  brandId: string,
  accessToken: string | null = null,
): Promise<BrandDeleteOutcome> {
  return invokeBrandDelete(
    { brand_id: brandId, mode: "discard_draft" },
    accessToken,
  );
}
