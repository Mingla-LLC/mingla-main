// @ts-ignore — Deno ESM import
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
// @ts-ignore — Deno ESM import
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { withMoneyAdmins } from "./hostMoments.ts";
import { type SaidWords } from "./push/words.ts";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, accept-language",
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function isValidUuid(input: unknown): input is string {
  return typeof input === "string" && UUID_REGEX.test(input);
}

export function serviceRoleClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}

export async function requireUserId(req: Request): Promise<string | Response> {
  const authHeader = req.headers.get("authorization") ?? "";
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return jsonResponse({ error: "unauthenticated" }, 401);

  const token = tokenMatch[1];
  const userClient = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { global: { headers: { Authorization: `Bearer ${token}` } } },
  );
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) return jsonResponse({ error: "unauthenticated" }, 401);
  return data.user.id;
}

export async function requirePaymentsManager(
  supabase: SupabaseClient,
  brandId: string,
  userId: string,
): Promise<Response | null> {
  // #3660 Phase 3 — bank mutate is brand_owner only.
  const { data: canManage, error } = await supabase.rpc(
    "biz_can_mutate_payouts_for_brand",
    { p_brand_id: brandId, p_user_id: userId },
  );
  if (error) {
    console.error("[stripeEdgeAuth] permission RPC failed:", error);
    return jsonResponse({ error: "internal_error" }, 500);
  }
  if (canManage !== true) {
    return jsonResponse({ error: "forbidden", detail: "permission_denied" }, 403);
  }
  return null;
}

/** #3660 Phase 3 — status/balances viewers (owner/admin/FM). */
export async function requirePaymentsViewer(
  supabase: SupabaseClient,
  brandId: string,
  userId: string,
): Promise<Response | null> {
  const { data: canView, error } = await supabase.rpc(
    "biz_can_view_payments_for_brand",
    { p_brand_id: brandId, p_user_id: userId },
  );
  if (error) {
    console.error("[stripeEdgeAuth] view permission RPC failed:", error);
    return jsonResponse({ error: "internal_error" }, 500);
  }
  if (canView !== true) {
    return jsonResponse({ error: "forbidden", detail: "permission_denied" }, 403);
  }
  return null;
}

// #3660 Phase 3: mutate / requirePaymentsManager audience is brand_owner only.
// View/notify audience is BRAND_PAYMENTS_VIEW_ROLES (owner/admin/FM).
export const BRAND_PAYMENTS_ROLES = [
  "brand_owner",
] as const;

export const BRAND_PAYMENTS_VIEW_ROLES = [
  "brand_owner",
  "brand_admin",
  "finance_manager",
] as const;

/**
 * META-ORCH-1074 Sub-A — role-parameterized audience resolver. Returns the
 * deduped, accepted, not-removed brand_team_members user_ids whose role is in
 * `roles`. Generalizes getBrandPaymentManagerUserIds so a notification type can
 * target any role-set (per the §3.A.3 per-type recipient matrix). Returns [] on
 * empty roles or DB error (caller fans out to whoever resolves).
 */
export async function getBrandTeamUserIdsByRoles(
  supabase: SupabaseClient,
  brandId: string,
  roles: readonly string[],
): Promise<string[]> {
  if (!Array.isArray(roles) || roles.length === 0) return [];
  const { data, error } = await supabase
    .from("brand_team_members")
    .select("user_id, role")
    .eq("brand_id", brandId)
    .is("removed_at", null)
    .not("accepted_at", "is", null)
    .in("role", roles as string[]);
  if (error) {
    console.error("[stripeEdgeAuth] brand team-by-roles lookup failed:", error);
    return [];
  }
  const userIds = Array.from(new Set((data ?? []).map((row) => String(row.user_id))));
  return await withMoneyAdmins(supabase, brandId, roles, userIds);
}

/**
 * Strict twin of getBrandTeamUserIdsByRoles for durable outbox drains.
 * Empty roles still return [] (nothing to notify). A query ERROR throws so the
 * caller cannot mark a notice complete after a failed recipient lookup.
 */
export async function getBrandTeamUserIdsByRolesOrThrow(
  supabase: SupabaseClient,
  brandId: string,
  roles: readonly string[],
): Promise<string[]> {
  if (!Array.isArray(roles) || roles.length === 0) return [];
  const { data, error } = await supabase
    .from("brand_team_members")
    .select("user_id, role")
    .eq("brand_id", brandId)
    .is("removed_at", null)
    .not("accepted_at", "is", null)
    .in("role", roles as string[]);
  if (error) {
    throw new Error(
      `brand team-by-roles lookup failed: ${error.message ?? String(error)}`,
    );
  }
  const userIds = Array.from(new Set((data ?? []).map((row) => String(row.user_id))));
  return await withMoneyAdmins(supabase, brandId, roles, userIds);
}

// Payout notices still reach the view audience (owner/admin/FM), not mutate-only.
export async function getBrandPaymentManagerUserIds(
  supabase: SupabaseClient,
  brandId: string,
): Promise<string[]> {
  return getBrandTeamUserIdsByRoles(supabase, brandId, BRAND_PAYMENTS_VIEW_ROLES);
}

/**
 * META-ORCH-1074 Sub-A (Sub-D §2, F5) — currency-aware money formatter for the
 * `{amount}` copy slot. Charges are per-seller-currency; NEVER hardcode £/$/€
 * and NEVER fall back to GBP (ORCH-1034 rule). Formats minor units (cents) to a
 * localized currency string via Intl.NumberFormat. Zero-decimal currencies
 * (JPY/KRW/VND/…) keep their value un-divided. If `currency` is missing/blank
 * that is a caller data bug — we return the bare numeric string rather than
 * papering over it with a wrong symbol.
 */
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

export function formatMoneyCents(
  amountCents: number,
  currency: string | null | undefined,
): string {
  const code = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  const cents = Number.isFinite(amountCents) ? amountCents : 0;
  if (code.length !== 3) {
    // Missing/invalid currency — surface the number without a wrong symbol.
    return String(Math.round(cents) / 100);
  }
  const isZeroDecimal = ZERO_DECIMAL_CURRENCIES.has(code);
  const major = isZeroDecimal ? Math.round(cents) : cents / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
    }).format(major);
  } catch {
    // Unknown ISO code to Intl — fall back to "CODE 12.34", still no GBP.
    return `${code} ${major.toFixed(isZeroDecimal ? 0 : 2)}`;
  }
}

export type DispatchNotificationResult = {
  providerAccepted: boolean;
  retryPending: boolean;
  manualReview: boolean;
  providerMessageId: string | null;
};

export class NotificationDispatchError extends Error {
  readonly retryPending: boolean;
  readonly manualReview: boolean;

  constructor(
    message: string,
    options: { retryPending: boolean; manualReview: boolean },
  ) {
    super(message);
    this.name = "NotificationDispatchError";
    this.retryPending = options.retryPending;
    this.manualReview = options.manualReview;
  }
}

export async function dispatchNotification(
  input: {
    userId?: string | null;
    emailTo?: string | null;
    brandId?: string | null;
    type: string;
    title: string;
    body: string;
    /** #4931: what the words were made from, so the team's own wording can use the same details. */
    words?: SaidWords;
    data?: Record<string, unknown>;
    relatedId?: string | null;
    relatedType?: string | null;
    idempotencyKey?: string | null;
    deepLink?: string | null;
    skipPush?: boolean;
    /**
     * Issue #1791 — notify-dispatch has always read `pushOverrides` off the
     * request body (notify-dispatch/index.ts:591, applied at :1004-1012) but no
     * TypeScript caller could reach it, so `collapseId` was dead capability.
     * The venue-order escalation ladder needs it: every rung re-pushes with the
     * SAME collapse id so a waiting order shows as ONE alert that gets louder,
     * not four unread badges for one ticket (SPEC #1788 P-55).
     */
    pushOverrides?: {
      collapseId?: string;
      threadId?: string;
      buttons?: Array<{ id: string; text: string }>;
    };
    // ORCH-0785: opt into Mingla brand shell for email path.
    emailVariant?: "generic_notification";
    emailCta?: { label: string; url: string };
  },
): Promise<DispatchNotificationResult> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    throw new Error("dispatchNotification: Supabase env vars missing");
  }
  const response = await fetch(`${supabaseUrl}/functions/v1/notify-dispatch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const result = await response.json().catch(() => ({})) as {
    success?: unknown;
    providerAccepted?: unknown;
    retryPending?: unknown;
    manualReview?: unknown;
    providerMessageId?: unknown;
    reason?: unknown;
  };
  const providerAccepted = result.providerAccepted === true;
  const retryPending = result.retryPending === true;
  const manualReview = result.manualReview === true;
  if (
    !response.ok || result.success === false ||
    (input.emailTo && !providerAccepted)
  ) {
    const reason = typeof result.reason === "string"
      ? result.reason
      : `http_${response.status}`;
    throw new NotificationDispatchError(
      `notify-dispatch failed:${reason}`,
      { retryPending, manualReview },
    );
  }
  return {
    providerAccepted,
    retryPending,
    manualReview,
    providerMessageId: typeof result.providerMessageId === "string"
      ? result.providerMessageId
      : null,
  };
}
