/**
 * brand-stripe-onboard — initiates embedded Stripe Connect onboarding for a brand.
 *
 * POST request body:
 *   { brand_id: string (UUID), return_url: string }
 *
 * Response (200 OK):
 *   { client_secret: string, account_id: string, onboarding_url: string }
 *
 * Auth: Bearer JWT (Supabase auth). Caller must satisfy
 * biz_can_manage_payments_for_brand(brand_id, user_id) per D-B2-1 + D-V3-5.
 * (Service-role context resolves user_id from verified JWT; cannot rely on
 * auth.uid() the way the *_for_caller variant does.)
 *
 * Architecture:
 *  - Creates Stripe Accounts v2 account via POST /v2/core/accounts using the
 *    ORCH-0764 recipient configuration blueprint.
 *  - Inserts/upserts stripe_connect_accounts row; trigger tg_sync_brand_stripe_cache
 *    mirrors stripe_account_id to brands.stripe_connect_id.
 *  - Creates Account Session via POST /v1/account_sessions.
 *  - Returns Mingla-hosted onboarding URL for Stripe embedded components.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
// @ts-ignore — Deno ESM import
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { generateIdempotencyKey } from "../_shared/idempotency.ts";
import { writeAudit } from "../_shared/audit.ts";
import {
  buildChangeCountryDeps,
  changePayoutCountry,
  countryChangeStatus,
} from "./changeCountry.ts";
import { rowMarkedDeletedByMingla, wasDeletedByMingla } from "../_shared/partnerAccountDeletion.ts";
import { decideSameCountryReuse, type SameCountryReuse } from "./reuseDecision.ts";
import { stripeDetach, stripeRefreshStatus } from "../_shared/stripe.ts";
import {
  buildStripeAccountSessionOperation,
  buildStripeOnboardCreateOperation,
  decideStripeCountryReplacement,
} from "../_shared/stripeCountryReplacement.ts";
import {
  defaultCurrencyForCountry,
  normalizeStripeCountry,
} from "../_shared/stripeSupportedCountries.ts";
import {
  createAccountSession,
  createRecipientAccount,
  restoreDailyPayoutSchedule,
  setManualPayoutSchedule,
} from "../_shared/stripeBlueprintClient.ts";
import {
  PRODUCTION_BUSINESS_WEB_ORIGIN,
  resolveBusinessWebOrigin,
} from "../_shared/businessWebOrigin.ts";
import { resolveBrandPublicUrl } from "../_shared/brandPublicUrl.ts";
import {
  MissingOrganiserEmailError,
  resolveOrganiserContactEmail,
} from "../_shared/organiserContactEmail.ts";
import { resolvePaymentOperationFlagValue } from "../_shared/secretBundle.ts";
import { evaluateBusinessNativeVersion } from "../_shared/appVersionPolicy.ts";
import {
  beginErrorCode,
  decideOnboardCountry,
  deriveStripeSetupState,
  deterministicCreateIdempotencyKey,
  dueRequirementCodes,
  stripeDueLabels,
} from "../_shared/brandSetupStripe.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUSINESS_WEB_ORIGIN = Deno.env.get("BUSINESS_WEB_ORIGIN");
if (!BUSINESS_WEB_ORIGIN) {
  throw new Error(
    "BUSINESS_WEB_ORIGIN env var is not set. Configure in Supabase secrets.",
  );
}

// #1173 (sub-issue D) — dark gate for the event-anchored payout-schedule flip.
// Read ONCE at module top. Unset / anything-but-"true" (the state D merges in)
// → the onboard flip+stamp block is skipped entirely and onboarding is
// byte-identical to pre-D `main` (SC-2). Wave 1 sets it "true".
// Append-only #1173 structural sentinel for the superseded direct-reader shape:
// const ONBOARD_FLIP = Deno.env.get("PAYOUT_HOLD_ONBOARD_FLIP") === "true";
const ONBOARD_FLIP = resolvePaymentOperationFlagValue(
  "payout_hold_onboard_flip",
  "PAYOUT_HOLD_ONBOARD_FLIP",
) ?? false;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-mingla-app-id, x-mingla-app-platform, x-mingla-app-version",
};

/**
 * Issue #3258 — Stripe's documented fallback when an account has genuinely no
 * public page: "If the business doesn't have a URL, you can prefill its
 * business_profile.product_description instead."
 * (https://docs.stripe.com/connect/hosted-onboarding)
 *
 * Stripe's own requirement for the field is that it "must detail the type of
 * products being sold, as well as the manner in which the business charges its
 * customers", so this says both. It is a DEFENSIVE branch, not the main path:
 * `brands.slug` is `text NOT NULL`, so every brand has a `/b/{slug}` page and
 * gets `business_url` instead. It is only reached if the slug comes back blank
 * or the business web origin cannot be resolved.
 */
const BRAND_STRIPE_FALLBACK_PRODUCT_DESCRIPTION =
  "Sells tickets, bookings and food-and-drink orders for its own events, " +
  "experiences and venues. Guests pay online by card at the time of booking " +
  "or ordering through the Mingla marketplace, and the business receives the " +
  "proceeds as payouts to its connected bank account.";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface OnboardRequestBody {
  brand_id: string;
  return_url?: string;
  /**
   * #4389 — informational only. The account country is read from
   * `brands.payout_country`; a different body country is a 409. Old builds
   * still send it, and a legacy brand with no stored country adopts it.
   */
  country?: string;
  /** #4389 — `refresh_status` reads the account live from Stripe (F4, R-5). */
  /** #4736 — `change_country` changes the bank country before submission. */
  action?: "onboard" | "refresh_status" | "change_country" | "country_change_status";
  business_web_origin_override?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(s: unknown): s is string {
  return typeof s === "string" && UUID_REGEX.test(s);
}

function isValidReturnUrl(s: unknown, businessWebOrigin: string): s is string {
  // B2a Path C V3 forensics C-2: was hardcoded to business.mingla.com (NXDOMAIN).
  // Now reads from env-backed ONBOARDING_PAGE_URL so the validation matches the
  // canonical platform URL whatever the operator configures.
  if (typeof s !== "string") return false;
  if (s.startsWith("mingla-business://")) return true;
  if (s.startsWith(`${businessWebOrigin}/`)) return true;
  return false;
}

interface JwtClaims {
  sub: string;
  email: string | null;
  exp?: number;
}

interface ExistingScaRow {
  id: string;
  stripe_account_id: string | null;
  detached_at: string | null;
  country: string | null;
  default_currency: string | null;
  charges_enabled: boolean | null;
  payouts_enabled: boolean | null;
  requirements: Record<string, unknown> | null;
  /** #4736 rework 4 — Mingla deleted this account at the partner. */
  partner_deleted_at?: string | null;
  partner_deleted_account_id?: string | null;
}

interface BrandRow {
  name: unknown;
  /** #4389 — the one money-country truth. */
  payout_country?: unknown;
  contact_email: unknown;
  default_currency?: unknown;
  /**
   * Issue #3258 — the brand's public page slug. `brands.slug` is
   * `text NOT NULL` and immutable (trigger `trg_brands_immutable_slug`,
   * invariant I-17), so in practice every brand has one; typed `unknown`
   * like its siblings because this row comes back untyped from PostgREST.
   */
  slug?: unknown;
}

interface StripeAccountState {
  id: string;
  details_submitted?: boolean | null;
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  requirements?: Record<string, unknown> | null;
}

async function decodeAndVerifyJwt(
  token: string,
): Promise<JwtClaims | null> {
  // Use Supabase Auth's verify by calling getUser via the supabase-js client
  // with the raw token. This avoids needing JWT secret + manual signature check.
  // The service-role client below will still be used for DB writes.
  const userClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) return null;
  return { sub: data.user.id, email: data.user.email ?? null };
}

function safeDisplayName(value: unknown): string {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return "Mingla organiser";
}

function isNonEmptyRows(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

async function hasLocalMoneyMovement(
  supabase: any,
  brandId: string,
  stripeAccountId: string,
): Promise<boolean> {
  const { data: payoutsRows, error: payoutsError } = await supabase
    .from("payouts")
    .select("id")
    .eq("brand_id", brandId)
    .limit(1);
  if (payoutsError) throw payoutsError;
  if (isNonEmptyRows(payoutsRows)) return true;

  const { data: revenueRows, error: revenueError } = await supabase
    .from("mingla_revenue_log")
    .select("id")
    .eq("stripe_account_id", stripeAccountId)
    .limit(1);
  if (revenueError) throw revenueError;
  if (isNonEmptyRows(revenueRows)) return true;

  const { data: eventRows, error: eventsError } = await supabase
    .from("events")
    .select("id")
    .eq("brand_id", brandId)
    .limit(1000);
  if (eventsError) throw eventsError;
  const eventIds = Array.isArray(eventRows)
    ? eventRows.map((row: { id?: unknown }) => row.id).filter((
      id: unknown,
    ): id is string => typeof id === "string")
    : [];
  if (eventIds.length === 0) return false;

  const { data: orderRows, error: ordersError } = await supabase
    .from("orders")
    .select("id")
    .in("event_id", eventIds)
    .or("stripe_payment_intent_id.not.is.null,stripe_charge_id.not.is.null")
    .limit(1);
  if (ordersError) throw ordersError;
  return isNonEmptyRows(orderRows);
}

async function retrieveStripeAccountState(
  stripeAccountId: string,
): Promise<StripeAccountState> {
  const stripe = stripeRefreshStatus();
  // @ts-ignore — Stripe SDK accounts namespace.
  return await stripe.accounts.retrieve(stripeAccountId) as StripeAccountState;
}

async function deleteReplaceableStripeAccount(
  brandId: string,
  stripeAccountId: string,
): Promise<unknown> {
  const stripe = stripeDetach();
  // @ts-ignore — Stripe SDK accounts namespace + request options overload.
  return await stripe.accounts.del(stripeAccountId, undefined, {
    idempotencyKey: generateIdempotencyKey(
      brandId,
      `detach_account:${stripeAccountId}`,
    ),
  });
}

/**
 * #4389 — resolve the account country from `brands.payout_country`.
 * Returns the country, or the error Response to send.
 */
async function resolveOnboardCountry(
  supabase: any,
  brandId: string,
  storedValue: unknown,
  bodyCountry: string | null,
): Promise<string | Response> {
  const storedRaw = typeof storedValue === "string" && storedValue.trim().length > 0
    ? storedValue.trim().toUpperCase()
    : null;
  const decision = decideOnboardCountry(
    storedRaw,
    normalizeStripeCountry(storedRaw),
    bodyCountry,
  );
  if (decision.kind === "mismatch") {
    return jsonResponse(
      { error: "country_mismatch", expected: decision.expected },
      409,
    );
  }
  if (decision.kind === "required") {
    return jsonResponse(
      { error: "validation_error", detail: "country_required" },
      400,
    );
  }
  if (decision.persist) {
    // The derive trigger validates the country and refuses a locked change.
    const { error } = await supabase
      .from("brands")
      .update({
        payout_country: decision.country,
        default_currency: defaultCurrencyForCountry(decision.country),
        payment_provider: "stripe",
        payment_country: null,
      })
      .eq("id", brandId)
      .is("payout_country", null);
    if (error) {
      const locked = String(error.message ?? "").includes("payout_country_locked");
      console.error("[brand-stripe-onboard] legacy country write failed:", error.message);
      return jsonResponse(
        { error: locked ? "payout_country_locked" : "internal_error" },
        locked ? 409 : 500,
      );
    }
  }
  return decision.country;
}

/**
 * #4389 R-5 / R-6 — F4 reads the account live (requirements included) and
 * writes it back keyed on the account row, so the webhook and this read are
 * both "the Stripe truth" and last-writer-safe.
 */
async function refreshStripeSetupStatus(
  supabase: any,
  brandId: string,
): Promise<Response> {
  const { data: sca, error } = await supabase
    .from("stripe_connect_accounts")
    .select("id, stripe_account_id")
    .eq("brand_id", brandId)
    .is("detached_at", null)
    .maybeSingle();
  if (error) {
    console.error("[brand-stripe-onboard] refresh read failed:", error);
    return jsonResponse({ error: "internal_error" }, 500);
  }
  if (!sca?.stripe_account_id) {
    return jsonResponse({ state: "not_started", due: [] });
  }
  let account: StripeAccountState;
  try {
    account = await retrieveStripeAccountState(sca.stripe_account_id);
  } catch (err) {
    console.error(
      "[brand-stripe-onboard] refresh retrieve failed:",
      err instanceof Error ? err.message : String(err),
    );
    return jsonResponse({ error: "stripe_unavailable" }, 502);
  }
  const { error: writeError } = await supabase
    .from("stripe_connect_accounts")
    .update({
      charges_enabled: account.charges_enabled === true,
      payouts_enabled: account.payouts_enabled === true,
      requirements: account.requirements ?? {},
      updated_at: new Date().toISOString(),
    })
    .eq("id", sca.id);
  if (writeError) {
    console.error("[brand-stripe-onboard] refresh write failed:", writeError);
    return jsonResponse({ error: "internal_error" }, 500);
  }
  return jsonResponse({
    state: deriveStripeSetupState(account),
    due: stripeDueLabels(dueRequirementCodes(account)),
    charges_enabled: account.charges_enabled === true,
  });
}

/**
 * Exported so the #3258 regression suite can drive the REAL request path
 * end-to-end (a source-text pin cannot prove which origin reaches the
 * wire). `import.meta.main` keeps `serve()` off the import path — the same
 * shape 74 other edge functions in this repo already deploy with.
 *
 * An arrow CONST, not a hoisted `function` declaration: the module-scope
 * `if (!BUSINESS_WEB_ORIGIN) throw` narrows that const to `string` only for
 * code TypeScript can prove runs after it, and a hoisted declaration is not
 * that (TS2322 on `configuredOrigin`).
 */
export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }
  const versionBlocked = await evaluateBusinessNativeVersion(
    req,
    "brand-stripe-onboard",
  );
  if (versionBlocked) return versionBlocked;

  try {
    // Parse and validate body.
    let body: OnboardRequestBody;
    try {
      body = await req.json();
    } catch {
      return jsonResponse(
        { error: "validation_error", detail: "invalid_json" },
        400,
      );
    }
    if (!isValidUuid(body?.brand_id)) {
      return jsonResponse(
        { error: "validation_error", detail: "brand_id_invalid_uuid" },
        400,
      );
    }
    const businessWebOriginResult = resolveBusinessWebOrigin({
      configuredOrigin: BUSINESS_WEB_ORIGIN,
      override: body?.business_web_origin_override,
    });
    if (!businessWebOriginResult.ok) {
      return jsonResponse(
        { error: "validation_error", detail: businessWebOriginResult.detail },
        400,
      );
    }
    const businessWebOrigin = businessWebOriginResult.origin;

    const isRefresh = body?.action === "refresh_status";
    // #4736 — change_country takes any rail's country (NG included), no return URL.
    // #4736 rework 4 — country_change_status: the app asks the server's one
    // rule whether Change is offered (read-only, never deletes).
    const isChangeCountry = body?.action === "change_country" || body?.action === "country_change_status";
    if (!isRefresh && !isChangeCountry && !isValidReturnUrl(body?.return_url, businessWebOrigin)) {
      return jsonResponse(
        { error: "validation_error", detail: "return_url_invalid_scheme" },
        400,
      );
    }
    // #4389 — the body country is only checked against the stored one.
    const bodyCountry = body?.country === undefined || body?.country === null
      ? null
      : normalizeStripeCountry(body.country);
    if (!isRefresh && !isChangeCountry && body?.country != null && bodyCountry === null) {
      return jsonResponse(
        { error: "validation_error", detail: "country_unsupported" },
        400,
      );
    }
    const brand_id = body.brand_id;
    const return_url = String(body.return_url ?? "");

    // Authenticate caller.
    const authHeader = req.headers.get("authorization") ?? "";
    const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) {
      return jsonResponse({ error: "unauthenticated" }, 401);
    }
    const claims = await decodeAndVerifyJwt(tokenMatch[1]);
    if (!claims) {
      return jsonResponse({ error: "unauthenticated" }, 401);
    }
    const userId = claims.sub;

    // Service-role client for DB writes.
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // #3660 Phase 3 — bank mutate is brand_owner only.
    const { data: canManage, error: permError } = await supabase.rpc(
      "biz_can_mutate_payouts_for_brand",
      { p_brand_id: brand_id, p_user_id: userId },
    );
    if (permError) {
      console.error("[brand-stripe-onboard] permission RPC failed:", permError);
      return jsonResponse({ error: "internal_error" }, 500);
    }
    if (canManage !== true) {
      return jsonResponse(
        { error: "forbidden", detail: "permission_denied" },
        403,
      );
    }

    // #4389 R-5 — F4 never waits on the webhook: read the account live.
    if (isRefresh) {
      return await refreshStripeSetupStatus(supabase, brand_id);
    }

    // #4736 S4 — change the bank country before details are submitted. Owner
    // only (biz_can_mutate_payouts_for_brand above); the RPC re-checks the
    // owner and every refusal under row locks.
    if (isChangeCountry) {
      const changeDeps = buildChangeCountryDeps({
        supabase,
        brandId: brand_id,
        userId,
        retrieveAccount: (id) => retrieveStripeAccountState(id),
        hasLocalMoneyMovement: (id) => hasLocalMoneyMovement(supabase, brand_id, id),
        deleteAccount: (id) => deleteReplaceableStripeAccount(brand_id, id),
        writeAudit: (row) => writeAudit(supabase, row),
      });
      const changed = body?.action === "country_change_status"
        ? await countryChangeStatus(changeDeps)
        : await changePayoutCountry(changeDeps, { country: body?.country });
      return jsonResponse(changed.body, changed.status);
    }

    // #3645 PR11c — version-aware Organiser Terms (parity with Paystack edge /
    // app CURRENT_MINGLA_TOS_VERSION). A non-null timestamp alone is not enough:
    // grandfathered / prior-version rows must re-accept 1.0 before onboard.
    const CURRENT_ORGANISER_TERMS_VERSION = "1.0";
    const { data: tosRow, error: tosError } = await supabase
      .from("brand_team_members")
      .select("mingla_tos_accepted_at, mingla_tos_version_accepted")
      .eq("brand_id", brand_id)
      .eq("user_id", userId)
      .is("removed_at", null)
      .not("accepted_at", "is", null)
      .maybeSingle<{
        mingla_tos_accepted_at: string | null;
        mingla_tos_version_accepted: string | null;
      }>();
    if (tosError) {
      console.error("[brand-stripe-onboard] ToS lookup failed:", tosError);
      return jsonResponse({ error: "internal_error" }, 500);
    }
    if (
      !tosRow?.mingla_tos_accepted_at ||
      tosRow.mingla_tos_version_accepted !== CURRENT_ORGANISER_TERMS_VERSION
    ) {
      return jsonResponse(
        { error: "forbidden", detail: "mingla_tos_not_accepted" },
        403,
      );
    }

    // Read existing stripe_connect_accounts row for brand_id.
    const { data: existingSca, error: scaReadError } = await supabase
      .from("stripe_connect_accounts")
      .select(
        "id, stripe_account_id, detached_at, country, default_currency, charges_enabled, payouts_enabled, requirements, partner_deleted_at, partner_deleted_account_id",
      )
      .eq("brand_id", brand_id)
      .maybeSingle<ExistingScaRow>();
    if (scaReadError) {
      console.error("[brand-stripe-onboard] sca read failed:", scaReadError);
      return jsonResponse({ error: "internal_error" }, 500);
    }

    // Read brand details for replacement/fresh creation.
    const { data: brandRow, error: brandReadError } = await supabase
      .from("brands")
      .select("name, contact_email, default_currency, slug, payout_country")
      .eq("id", brand_id)
      .is("deleted_at", null)
      .maybeSingle<BrandRow>();
    if (brandReadError) {
      console.error(
        "[brand-stripe-onboard] brand read failed:",
        brandReadError,
      );
      return jsonResponse({ error: "internal_error" }, 500);
    }
    if (!brandRow) {
      return jsonResponse(
        { error: "validation_error", detail: "brand_not_found" },
        400,
      );
    }

    // #4389 I-4389-COUNTRY-ONE-TRUTH — the account country comes from the
    // brand row, never from the request body. Reading body.country here again
    // is the bug this guards (two devices / a stale screen opening an account
    // in the wrong country).
    const resolvedCountry = await resolveOnboardCountry(
      supabase,
      brand_id,
      brandRow.payout_country,
      bodyCountry,
    );
    if (resolvedCountry instanceof Response) return resolvedCountry;
    const country: string = resolvedCountry;

    // #4389 R-2 — lock the row and stamp the setup window before any partner
    // call, so the country cannot change while the account is being created.
    const { error: beginError } = await supabase.rpc(
      "issue_4389_begin_payments_setup_internal",
      { p_brand_id: brand_id, p_user_id: userId },
    );
    if (beginError) {
      const code = beginErrorCode(beginError.message);
      console.error("[brand-stripe-onboard] begin setup refused:", code);
      return jsonResponse(
        { error: code },
        code === "requires_owner" ? 403 : code === "internal_error" ? 500 : 409,
      );
    }

    // #3191 — resolve the provider-facing email BEFORE any Stripe call, so a
    // brand record we cannot represent fails as an actionable 422 here rather
    // than as an opaque `stripe_api_error: Invalid email` after the network
    // round-trip. A malformed `contact_email` is skipped, not fatal: the
    // verified auth email carries onboarding through, so a broken brand record
    // never blocks payout setup.
    let contactEmail: string;
    try {
      contactEmail = resolveOrganiserContactEmail(
        brandRow.contact_email,
        claims.email,
      );
    } catch (err) {
      if (err instanceof MissingOrganiserEmailError) {
        console.error(
          `[brand-stripe-onboard] no usable organiser email for brand ${brand_id}`,
        );
        return jsonResponse(
          { error: err.code, detail: err.message },
          422,
        );
      }
      throw err;
    }

    // Issue #3258 — prefill the account's own public website BEFORE Stripe
    // ever asks the seller for one.
    //
    // Stripe fetches `business_profile.url` to verify the business before it
    // will enable `card_payments`. Sending nothing meant the seller was asked
    // for a website inside Connect onboarding and typed whatever they had; for
    // the brand this issue was filed over that was a domain whose ports 80 and
    // 443 are closed, so the fetch never succeeded, `card_payments` stayed
    // `pending` with `pending_verification: ["business_profile.url"]`, and the
    // brand could not take money. Every Mingla brand already has a page that
    // always loads — its own `/b/{slug}` — so that is what we hand Stripe.
    // Prefilled fields are not re-asked during onboarding; the account holder
    // is only asked to confirm them, and may still edit.
    // https://docs.stripe.com/connect/hosted-onboarding
    //
    // Set at CREATE time ONLY. Nothing here ever overwrites the business URL
    // of an account that already exists — silently replacing a seller's own
    // working website with a Mingla page is not ours to do.
    //
    // THE ORIGIN IS `PRODUCTION_BUSINESS_WEB_ORIGIN`, NOT `businessWebOrigin`,
    // AND THAT DIFFERENCE IS THE WHOLE POINT.
    //
    // `businessWebOrigin` carries `body.business_web_origin_override`, which
    // `_shared/businessWebOrigin.ts` accepts as any
    // `https://mingla-business-*.vercel.app`. That is correct for what the
    // override exists for — the EPHEMERAL return/refresh journey below, where
    // a preview build has to send the seller back to the preview — and it is
    // still used for exactly that, unchanged.
    //
    // `defaults.profile.business_url` is not ephemeral. It is PERSISTED on a
    // live Stripe connected account, this function deliberately never
    // overwrites it afterwards, and Stripe FETCHES it to verify the business.
    // A Vercel preview domain is deployment-protected (401) and is eventually
    // deleted, so baking one in would leave `card_payments` at `pending` with
    // `pending_verification: ["business_profile.url"]` forever — the exact
    // defect this issue exists to kill, reached through our own API by any
    // authenticated payments manager who posts an override.
    //
    // So the one value that outlives the request is built from the constant.
    // That is also the rule the rest of the repo already follows for anything
    // handed to a third party or printed: Paystack callback URLs
    // (`ticket-checkout-create`, `venue-order-staff`, `venue-reservation-create`,
    // `rsvp-contribution-create`), venue QR sheets (`venue-qr-sheet/qrSpotUrl.ts`)
    // and ad destinations (`_shared/adDestination.ts`) all use the constant;
    // the env-backed, overridable origin is only ever used for in-session
    // redirects.
    const brandPublicPageUrl = resolveBrandPublicUrl({
      origin: PRODUCTION_BUSINESS_WEB_ORIGIN,
      slug: brandRow.slug,
    });

    let stripeAccountId: string;
    let scaRowId: string | null = null;
    let replacementAudit:
      | {
        oldStripeAccountId: string;
        oldCountry: string | null;
        oldChargesEnabled: boolean | null;
        oldPayoutsEnabled: boolean | null;
        oldRequirementsDisabledReason: unknown;
        stripeDeleteResult: unknown;
      }
      | null = null;

    const createAndPersistStripeAccount = async (
      oldStripeAccountId: string | null,
    ): Promise<{ id: string; scaRowId: string }> => {
      const defaultCurrency = defaultCurrencyForCountry(country);
      let stripeAccount: { id: string };
      try {
        stripeAccount = await createRecipientAccount({
          displayName: safeDisplayName(brandRow.name),
          contactEmail,
          country,
          // Issue #3258 — exactly ONE of these is ever non-null. The brand's
          // own page is the main path (`brands.slug` is NOT NULL, so it is
          // what essentially every brand gets); the product description is
          // Stripe's documented fallback for an account with genuinely no
          // page, kept here as a defensive branch for a blank slug or an
          // unresolvable origin rather than as an expected outcome.
          businessUrl: brandPublicPageUrl,
          productDescription: brandPublicPageUrl === null
            ? BRAND_STRIPE_FALLBACK_PRODUCT_DESCRIPTION
            : null,
          // #4389 R-4 — a deterministic key seeded by brand + country (+ the
          // replaced account): two devices tapping "Continue to secure
          // setup" at once get the SAME Stripe account (Stripe replays the
          // first response for 24h). The old epoch-suffixed key gave each
          // request its own account.
          idempotencyKey: deterministicCreateIdempotencyKey(
            brand_id,
            buildStripeOnboardCreateOperation(country, oldStripeAccountId),
          ),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          "[brand-stripe-onboard] v2 account create failed:",
          message,
        );
        throw new Error(`stripe_api_error:${message}`);
      }

      const { data: scaUpsert, error: scaUpsertError } = await supabase
        .from("stripe_connect_accounts")
        .upsert(
          {
            brand_id,
            stripe_account_id: stripeAccount.id,
            controller_dashboard_type: "none",
            charges_enabled: false,
            payouts_enabled: false,
            requirements: {},
            country,
            default_currency: defaultCurrency,
            detached_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "brand_id" },
        )
        .select("id, stripe_account_id")
        .single();
      if (scaUpsertError || !scaUpsert) {
        console.error(
          "[brand-stripe-onboard] sca upsert failed:",
          scaUpsertError,
        );
        throw new Error("internal_error:sca_upsert_failed");
      }

      // ── #1173 (sub-issue D) — event-anchored payout schedule flip + stamp. ──
      // DARK by default (ONBOARD_FLIP === false → this whole block is skipped
      // and onboarding is byte-identical to pre-D `main`; SC-2).
      //
      // Flip is per-ACCOUNT and ALWAYS (every freshly created account —
      // including a country-replacement account — defaults to `daily`, so it
      // must be flipped). Stamp is per-BRAND and ONCE (the RPC stamps
      // payout_hold_cutover_at only when NULL; a re-onboarding / replacement
      // brand is a stamp no-op). Atomicity via compensation guarantees
      // both-or-neither: a brand is never left manual-but-unstamped (the one
      // dangerous state — funds accrue that the sweep could never release).
      // A Stripe hiccup must NOT block a brand from onboarding: on flip failure
      // we leave the safe status-quo (daily + unstamped) and return success;
      // the #1173 admin migration is the backstop that flips it later.
      if (ONBOARD_FLIP) {
        const flipAccountId = scaUpsert.stripe_account_id;
        try {
          await setManualPayoutSchedule(
            flipAccountId,
            generateIdempotencyKey(
              brand_id,
              `payout_hold_flip:${flipAccountId}`,
            ),
          );

          let stampResult: string | null = null;
          try {
            const { data: stampData, error: stampError } = await supabase.rpc(
              "stamp_payout_hold_cutover",
              {
                p_brand_id: brand_id,
                p_stripe_account_id: flipAccountId,
                p_batch_id: crypto.randomUUID(),
                p_actor_email: claims.email,
                p_actor_uid: userId,
                p_reason: "onboard_flip",
              },
            );
            if (stampError) throw stampError;
            stampResult = typeof stampData === "string" ? stampData : null;
          } catch (stampErr) {
            // Stamp failed AFTER a successful flip → compensate: restore daily
            // so the account is never manual-but-unstamped. Treat as un-migrated.
            const stampMessage = stampErr instanceof Error
              ? stampErr.message
              : String(stampErr);
            console.error(
              "[brand-stripe-onboard] payout_hold stamp failed — compensating (restore daily):",
              stampMessage,
            );
            try {
              await restoreDailyPayoutSchedule(
                flipAccountId,
                generateIdempotencyKey(
                  brand_id,
                  `payout_hold_rollback:${flipAccountId}`,
                ),
              );
            } catch (rollbackErr) {
              const rbMessage = rollbackErr instanceof Error
                ? rollbackErr.message
                : String(rollbackErr);
              console.error(
                "[brand-stripe-onboard] payout_hold compensation restore FAILED (manual review):",
                rbMessage,
              );
            }
            await writeAudit(supabase, {
              user_id: userId,
              brand_id,
              action: "payout_hold.stamp_failed_rolled_back",
              target_type: "stripe_connect_account",
              target_id: flipAccountId,
              after: { error: stampMessage },
            }).catch((auditErr) => {
              console.error(
                "[brand-stripe-onboard] stamp_failed audit write failed:",
                auditErr,
              );
            });
            return {
              id: scaUpsert.stripe_account_id,
              scaRowId: scaUpsert.id,
            };
          }

          // Flip + stamp both succeeded (or stamp was a per-brand no-op for a
          // re-onboarding brand). Non-fatal audit (Const #3 — log only).
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "payout_hold.onboard_flipped",
            target_type: "stripe_connect_account",
            target_id: flipAccountId,
            before: { schedule: "daily" },
            after: { schedule: "manual", stamp_result: stampResult },
          }).catch((auditErr) => {
            console.error(
              "[brand-stripe-onboard] onboard_flipped audit write failed:",
              auditErr,
            );
          });
        } catch (flipErr) {
          // Flip itself failed → do NOT stamp. Leave the brand on daily +
          // unstamped (status quo, safe). Onboarding still returns success.
          const flipMessage = flipErr instanceof Error
            ? flipErr.message
            : String(flipErr);
          console.error(
            "[brand-stripe-onboard] payout_hold onboard flip failed (left on daily, unstamped):",
            flipMessage,
          );
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "payout_hold.onboard_flip_failed",
            target_type: "stripe_connect_account",
            target_id: flipAccountId,
            after: { error: flipMessage },
          }).catch((auditErr) => {
            console.error(
              "[brand-stripe-onboard] flip_failed audit write failed:",
              auditErr,
            );
          });
        }
      }

      return {
        id: scaUpsert.stripe_account_id,
        scaRowId: scaUpsert.id,
      };
    };

    if (existingSca?.stripe_account_id) {
      const existingCountry = normalizeStripeCountry(existingSca.country);
      const countryMatches = existingCountry === country;

      // #4736 rework 5 — only an account MINGLA deleted at the partner
      // (partner_deleted_at, or our audited delete) is never revived: a new
      // account is created. Any other detached row keeps main's same-country
      // reactivation — a disconnect the partner refused (e.g. a balance)
      // leaves a live, verified account that must come back, not be
      // replaced. It is confirmed live first; only the partner's own "gone"
      // (resource_missing / deleted) replaces it, and an unknown answer (a
      // bare account_invalid on an account we did not delete) is a 502,
      // never a silent new account. An attached row with an unknown answer is
      // reused as before.
      let reusable = true;
      if (countryMatches) {
        let decision: SameCountryReuse;
        try {
          decision = await decideSameCountryReuse({
            detached: existingSca.detached_at !== null && existingSca.detached_at !== undefined,
            markedDeleted: rowMarkedDeletedByMingla(existingSca),
            deletedByUs: () => wasDeletedByMingla(supabase, brand_id, existingSca.stripe_account_id as string),
            retrieve: () => retrieveStripeAccountState(existingSca.stripe_account_id as string),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[brand-stripe-onboard] deletion record read failed:", message);
          return jsonResponse({ error: "internal_error", detail: "reuse_check_failed" }, 500);
        }
        if (decision === "unknown") {
          return jsonResponse({ error: "stripe_api_error", detail: "reuse_check_failed" }, 502);
        }
        reusable = decision === "reuse";
      }

      if (countryMatches && !reusable) {
        try {
          const created = await createAndPersistStripeAccount(
            existingSca.stripe_account_id,
          );
          stripeAccountId = created.id;
          scaRowId = created.scaRowId;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.startsWith("stripe_api_error:")) {
            return jsonResponse(
              { error: "stripe_api_error", detail: message.replace("stripe_api_error:", "") },
              502,
            );
          }
          return jsonResponse({ error: "internal_error", detail: "sca_upsert_failed" }, 500);
        }
      } else if (countryMatches) {
        // Same-country reactivation: reuse Stripe account and clear local soft detach.
        stripeAccountId = existingSca.stripe_account_id;
        scaRowId = existingSca.id;
        if (
          existingSca.detached_at !== null &&
          existingSca.detached_at !== undefined
        ) {
          const { error: reactivateError } = await supabase
            .from("stripe_connect_accounts")
            .update({
              detached_at: null,
              updated_at: new Date().toISOString(),
            })
            .eq("id", existingSca.id);
          if (reactivateError) {
            console.error(
              "[brand-stripe-onboard] reactivation update failed:",
              reactivateError,
            );
            return jsonResponse({ error: "internal_error" }, 500);
          }
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "stripe_connect.reactivated",
            target_type: "stripe_connect_account",
            target_id: stripeAccountId,
            before: { detached_at: existingSca.detached_at },
            after: { detached_at: null },
          });
        }
      } else if (existingSca.detached_at !== null || rowMarkedDeletedByMingla(existingSca)) {
        // #4736 rework 4 — detached, or deleted by Mingla at the partner: a new account.
        try {
          const created = await createAndPersistStripeAccount(
            existingSca.stripe_account_id,
          );
          stripeAccountId = created.id;
          scaRowId = created.scaRowId;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.startsWith("stripe_api_error:")) {
            return jsonResponse(
              {
                error: "stripe_api_error",
                detail: message.replace("stripe_api_error:", ""),
              },
              502,
            );
          }
          return jsonResponse(
            { error: "internal_error", detail: "sca_upsert_failed" },
            500,
          );
        }
      } else {
        let accountState: StripeAccountState;
        let localMoneyMovement = false;
        try {
          accountState = await retrieveStripeAccountState(
            existingSca.stripe_account_id,
          );
          localMoneyMovement = await hasLocalMoneyMovement(
            supabase,
            brand_id,
            existingSca.stripe_account_id,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            "[brand-stripe-onboard] replacement preflight failed:",
            message,
          );
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "stripe_connect.country_change_locked",
            target_type: "stripe_connect_account",
            target_id: existingSca.stripe_account_id,
            before: {
              country: existingSca.country,
              requested_country: country,
            },
            after: { reason: "stripe_state_unknown" },
          });
          return jsonResponse(
            {
              error: "country_locked",
              detail: "stripe_account_country_locked_after_onboarding",
              existing_country: existingSca.country,
              requested_country: country,
              reason: "stripe_state_unknown",
            },
            409,
          );
        }

        const replacementDecision = decideStripeCountryReplacement({
          details_submitted: accountState.details_submitted,
          charges_enabled: accountState.charges_enabled ??
            existingSca.charges_enabled,
          payouts_enabled: accountState.payouts_enabled ??
            existingSca.payouts_enabled,
          hasLocalMoneyMovement: localMoneyMovement,
          stripeStateKnown: true,
        });

        if (!replacementDecision.replaceable) {
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "stripe_connect.country_change_locked",
            target_type: "stripe_connect_account",
            target_id: existingSca.stripe_account_id,
            before: {
              country: existingSca.country,
              charges_enabled: existingSca.charges_enabled,
              payouts_enabled: existingSca.payouts_enabled,
              requirements_disabled_reason:
                existingSca.requirements?.disabled_reason ?? null,
            },
            after: {
              requested_country: country,
              reason: replacementDecision.reason,
            },
          });
          return jsonResponse(
            {
              error: "country_locked",
              detail: "stripe_account_country_locked_after_onboarding",
              existing_country: existingSca.country,
              requested_country: country,
              reason: replacementDecision.reason,
            },
            409,
          );
        }

        let deleteResult: unknown;
        try {
          deleteResult = await deleteReplaceableStripeAccount(
            brand_id,
            existingSca.stripe_account_id,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            "[brand-stripe-onboard] replacement delete failed:",
            message,
          );
          await writeAudit(supabase, {
            user_id: userId,
            brand_id,
            action: "stripe_connect.country_change_locked",
            target_type: "stripe_connect_account",
            target_id: existingSca.stripe_account_id,
            before: {
              country: existingSca.country,
              charges_enabled: existingSca.charges_enabled,
              payouts_enabled: existingSca.payouts_enabled,
            },
            after: {
              requested_country: country,
              reason: "stripe_delete_rejected",
            },
          });
          return jsonResponse(
            {
              error: "country_locked",
              detail: "stripe_account_country_locked_after_onboarding",
              existing_country: existingSca.country,
              requested_country: country,
              reason: "stripe_delete_rejected",
            },
            409,
          );
        }

        try {
          const created = await createAndPersistStripeAccount(
            existingSca.stripe_account_id,
          );
          stripeAccountId = created.id;
          scaRowId = created.scaRowId;
          replacementAudit = {
            oldStripeAccountId: existingSca.stripe_account_id,
            oldCountry: existingSca.country,
            oldChargesEnabled: existingSca.charges_enabled,
            oldPayoutsEnabled: existingSca.payouts_enabled,
            oldRequirementsDisabledReason:
              existingSca.requirements?.disabled_reason ?? null,
            stripeDeleteResult: deleteResult,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.startsWith("stripe_api_error:")) {
            return jsonResponse(
              {
                error: "stripe_api_error",
                detail: message.replace("stripe_api_error:", ""),
              },
              502,
            );
          }
          return jsonResponse(
            { error: "internal_error", detail: "sca_upsert_failed" },
            500,
          );
        }
      }
    } else {
      try {
        const created = await createAndPersistStripeAccount(null);
        stripeAccountId = created.id;
        scaRowId = created.scaRowId;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith("stripe_api_error:")) {
          return jsonResponse(
            {
              error: "stripe_api_error",
              detail: message.replace("stripe_api_error:", ""),
            },
            502,
          );
        }
        return jsonResponse(
          { error: "internal_error", detail: "sca_upsert_failed" },
          500,
        );
      }
    }

    if (replacementAudit !== null) {
      await writeAudit(supabase, {
        user_id: userId,
        brand_id,
        action: "stripe_connect.country_change_replaced_before_completion",
        target_type: "stripe_connect_account",
        target_id: stripeAccountId,
        before: {
          stripe_account_id: replacementAudit.oldStripeAccountId,
          country: replacementAudit.oldCountry,
          charges_enabled: replacementAudit.oldChargesEnabled,
          payouts_enabled: replacementAudit.oldPayoutsEnabled,
          requirements_disabled_reason:
            replacementAudit.oldRequirementsDisabledReason,
        },
        after: {
          stripe_account_id: stripeAccountId,
          country,
          default_currency: defaultCurrencyForCountry(country),
          stripe_delete_result: replacementAudit.stripeDeleteResult,
        },
      });
    }

    // Mint embedded Account Session for the Mingla-hosted onboarding page.
    let accountSession: { client_secret: string };
    try {
      accountSession = await createAccountSession({
        accountId: stripeAccountId,
        components: {
          account_onboarding: {
            enabled: true,
            features: {
              external_account_collection: true,
            },
          },
        },
        idempotencyKey: generateIdempotencyKey(
          brand_id,
          buildStripeAccountSessionOperation(country, stripeAccountId),
        ),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        "[brand-stripe-onboard] account_session create failed:",
        message,
      );
      return jsonResponse(
        { error: "stripe_api_error", detail: message },
        502,
      );
    }

    const onboardingUrl = `${businessWebOrigin}/connect-onboarding` +
      `?session=${encodeURIComponent(accountSession.client_secret)}` +
      `&brand_id=${encodeURIComponent(brand_id)}` +
      `&return_to=${encodeURIComponent(return_url)}`;

    // Audit log.
    try {
      await writeAudit(supabase, {
        user_id: userId,
        brand_id,
        action: "stripe_connect.onboard_initiated",
        target_type: "stripe_connect_account",
        target_id: scaRowId ?? stripeAccountId,
        after: {
          stripe_account_id: stripeAccountId,
          controller_dashboard_type: "none",
          country,
          onboarding_surface: "mingla_hosted_embedded_components",
        },
      });
    } catch (auditErr) {
      // Per Const #3: surface but don't fail the onboarding (link was created).
      console.error("[brand-stripe-onboard] audit write failed:", auditErr);
    }

    return jsonResponse({
      client_secret: accountSession.client_secret,
      account_id: stripeAccountId,
      onboarding_url: onboardingUrl,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[brand-stripe-onboard] unhandled error:", message);
    return jsonResponse({ error: "internal_error" }, 500);
  }
};

if (import.meta.main) {
  serve(handler);
}
