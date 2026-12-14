import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  createStayPaymentSession,
  type PreparedStayPayment,
  type StayPaymentSession,
} from "../_shared/stayPaymentProvider.ts";
import { emailAdapter } from "../_shared/adapters/emailAdapter.ts";
import type { ClaimLinkAdmin } from "../_shared/claimLink.ts";
import {
  NO_VENUE_CLAIM,
  type VenueClaim,
  venueClaimFor,
  venueFlagOn,
  withClaim,
} from "../_shared/venueAppHandoff.ts";
import { smsAdapter } from "../_shared/adapters/smsAdapter.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-request-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/;
const actions = new Set([
  "quote",
  "create_group",
  "create_staff_group",
  "rotate_staff_payment_link",
  "revoke_staff_payment_link",
  "approve_request",
  "decline_request",
  "get_group",
  "list_staff_groups",
  "get_staff_group",
  "create_payment",
  "cancel_preview",
  "cancel",
  // issue #4420 wave 2 (D-S7) — "Email me the booking link again".
  "resend_guest_link",
]);
const MAX_REQUEST_BYTES = 262_144;
const STRICT_E164 = /^\+[1-9][0-9]{7,14}$/;
const COUNTRY_ISO = /^[A-Z]{2}$/;

type RequestBody = {
  action?: string;
  payload?: Record<string, unknown>;
  expectedVersion?: number | null;
};

type RpcError = { message?: string; code?: string };
type RpcClient = {
  rpc: (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: RpcError | null }>;
};

export type StayReservationsDependencies = {
  authenticateUser?: (
    url: string,
    anonKey: string,
    accessToken: string,
  ) => Promise<string | null>;
  createRpcClient?: (
    url: string,
    anonKey: string,
    authHeader: string,
  ) => RpcClient;
  createServiceRpcClient?: (
    url: string,
    serviceKey: string,
  ) => RpcClient;
  createPaymentSession?: (
    prepared: PreparedStayPayment,
    idempotencyKey: string,
  ) => Promise<StayPaymentSession>;
  sendPaymentLinkEmail?: typeof emailAdapter.send;
  sendPaymentLinkSms?: typeof smsAdapter.send;
};

function paymentLinkOrigin(): string | null {
  const raw = Deno.env.get("BUSINESS_WEB_ORIGIN") ??
    Deno.env.get("MINGLA_PUBLIC_WEB_BASE_URL") ?? "";
  if (!/^https:\/\/[^\s/]+(?::\d+)?$/.test(raw)) return null;
  return raw.replace(/\/$/, "");
}

async function mintPaymentLink(): Promise<{
  token: string;
  tokenHash: string;
  expiresAt: string;
}> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  );
  const tokenHash = `\\x${
    [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  }`;
  return {
    token,
    tokenHash,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function deliverStaffPaymentLink(input: {
  groupId: string;
  guest: Record<string, unknown>;
  url: string;
  sendEmail: boolean;
  sendSms: boolean;
  requestId: string;
  service: RpcClient;
  dependencies: StayReservationsDependencies;
}): Promise<{ emailStatus: string; smsStatus: string }> {
  const email = typeof input.guest.email === "string"
    ? input.guest.email.trim()
    : "";
  const phone = typeof input.guest.phone === "string"
    ? input.guest.phone.trim()
    : "";
  const guestName = typeof input.guest.name === "string"
    ? input.guest.name.trim()
    : "Guest";
  let emailResult: Awaited<ReturnType<typeof emailAdapter.send>> | null = null;
  let smsResult: Awaited<ReturnType<typeof smsAdapter.send>> | null = null;
  let emailThrown: string | null = null;
  let smsThrown: string | null = null;
  if (input.sendEmail) {
    try {
      emailResult = await (
        input.dependencies.sendPaymentLinkEmail ?? emailAdapter.send
      )({
        to: email,
        title: "Complete your Stay reservation",
        body:
          `Hi ${guestName},\n\nYour Stay reservation is being held for 24 hours. Use the secure link below to pay and confirm it.`,
        cta: { label: "Pay securely", url: input.url },
        idempotencyKey: `stay-staff-link:${input.groupId}:${input.requestId}`,
      });
    } catch (error) {
      emailThrown = error instanceof Error ? error.message : "send_failed";
    }
  }
  if (input.sendSms) {
    try {
      smsResult = await (
        input.dependencies.sendPaymentLinkSms ?? smsAdapter.send
      )({
        to: phone,
        brandName: "Mingla",
        message:
          `Mingla: complete your Stay reservation securely: ${input.url}`,
        messageType: "transactional",
      });
    } catch (error) {
      smsThrown = error instanceof Error ? error.message : "send_failed";
    }
  }
  const emailStatus = !input.sendEmail
    ? "not_requested"
    : emailResult?.status === "sent"
    ? "sent"
    : "failed";
  const smsStatus = !input.sendSms
    ? "not_requested"
    : smsResult?.status === "sent"
    ? "sent"
    : "failed";
  await input.service.rpc("issue_4188_update_staff_link_delivery", {
    p_group_id: input.groupId,
    p_email_status: emailStatus,
    p_sms_status: smsStatus,
    p_email_error_code: emailStatus === "failed"
      ? emailResult?.error ?? emailThrown ?? "send_failed"
      : null,
    p_sms_error_code: smsStatus === "failed"
      ? smsResult?.error ?? smsThrown ?? "send_failed"
      : null,
  });
  return { emailStatus, smsStatus };
}

async function captureInventoryChangedAlert(
  error: RpcError,
  payload: Record<string, unknown>,
  action: string,
  requestId: string,
  dependencies: StayReservationsDependencies,
): Promise<void> {
  if (!(error.message ?? "").includes("stay_inventory_changed")) return;
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !serviceKey) return;
  const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
    createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as unknown as RpcClient;
  const groupId =
    typeof payload.groupId === "string" && UUID.test(payload.groupId)
      ? payload.groupId
      : null;
  const venueId =
    typeof payload.venueId === "string" && UUID.test(payload.venueId)
      ? payload.venueId
      : null;
  const { error: alertError } = await service.rpc(
    "issue_1427_record_stay_operation_alert",
    {
      p_alert_key: `stay:inventory_changed:${requestId}`,
      p_alert_kind: "inventory_changed",
      p_severity: "critical",
      p_venue_id: venueId,
      p_group_id: groupId,
      p_offering_id: null,
      p_request_id: requestId,
      p_safe_metadata: { action },
    },
  );
  if (alertError) {
    console.warn(JSON.stringify({
      event: "stay_operation_alert_capture_failed",
      kind: "inventory_changed",
      requestId,
    }));
  }
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function hasUnsafeNumber(value: unknown, depth = 0): boolean {
  if (depth > 12) return true;
  if (typeof value === "number") return !Number.isSafeInteger(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeNumber(item, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.values(value).some((item) =>
      hasUnsafeNumber(item, depth + 1)
    );
  }
  return false;
}

function validKey(value: unknown): value is string {
  return typeof value === "string" && IDEMPOTENCY_KEY.test(value);
}

function validAdMatchData(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const allowed = new Set([
    "fbp",
    "fbc",
    "scid",
    "ttp",
    "clientUserAgent",
    "trackingOptOut",
  ]);
  if (Object.keys(data).some((key) => !allowed.has(key))) return false;
  if (
    data.trackingOptOut !== undefined &&
    typeof data.trackingOptOut !== "boolean"
  ) return false;
  return ["fbp", "fbc", "scid", "ttp", "clientUserAgent"].every((key) =>
    data[key] === undefined || data[key] === null ||
    (typeof data[key] === "string" && (data[key] as string).length <= 1024)
  );
}

function validGuest(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const guest = value as Record<string, unknown>;
  const keys = Object.keys(guest);
  if (
    keys.some((key) =>
      !["name", "email", "phone", "phoneCountryIso"].includes(key)
    )
  ) {
    return false;
  }
  if (typeof guest.name !== "string" || guest.name.trim().length < 1) {
    return false;
  }
  if (
    guest.email !== undefined && guest.email !== null &&
    typeof guest.email !== "string"
  ) return false;
  if (
    guest.phone !== undefined && guest.phone !== null && (
      typeof guest.phone !== "string" || !STRICT_E164.test(guest.phone.trim())
    )
  ) return false;
  if (
    guest.phoneCountryIso !== undefined && guest.phoneCountryIso !== null && (
      typeof guest.phoneCountryIso !== "string" ||
      !COUNTRY_ISO.test(guest.phoneCountryIso)
    )
  ) return false;
  if (guest.phoneCountryIso != null && guest.phone == null) return false;
  const hasEmail = typeof guest.email === "string" &&
    guest.email.trim().length >= 3;
  const hasPhone = typeof guest.phone === "string" &&
    STRICT_E164.test(guest.phone.trim());
  return hasEmail || hasPhone;
}

function validPayload(value: unknown): value is RequestBody {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const body = value as RequestBody;
  if (
    !body.action ||
    !actions.has(body.action) ||
    !body.payload ||
    typeof body.payload !== "object" ||
    Array.isArray(body.payload) ||
    hasUnsafeNumber(body.payload) ||
    (
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null &&
      (
        !Number.isSafeInteger(body.expectedVersion) ||
        body.expectedVersion < 1
      )
    )
  ) {
    return false;
  }
  const payload = body.payload;
  if (body.action === "quote") {
    return typeof payload.venueId === "string" &&
      UUID.test(payload.venueId) &&
      validKey(payload.idempotencyKey) &&
      Array.isArray(payload.lines) &&
      payload.lines.length >= 1 &&
      payload.lines.length <= 50;
  }
  if (body.action === "create_group") {
    return typeof payload.quoteId === "string" &&
      UUID.test(payload.quoteId) &&
      validKey(payload.idempotencyKey) &&
      (
        payload.attributionClickId === undefined ||
        (
          typeof payload.attributionClickId === "string" &&
          payload.attributionClickId.trim().length >= 8 &&
          payload.attributionClickId.trim().length <= 200 &&
          !/\s/.test(payload.attributionClickId)
        )
      ) &&
      validAdMatchData(payload.adMatchData) &&
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null &&
      validGuest(payload.guest);
  }
  if (body.action === "create_staff_group") {
    const paymentMethod = String(payload.paymentMethod ?? "");
    const sendEmail = payload.sendEmail === true;
    const sendSms = payload.sendSms === true;
    return typeof payload.quoteId === "string" &&
      UUID.test(payload.quoteId) &&
      validKey(payload.idempotencyKey) &&
      ["phone", "walk_in", "website", "instagram", "mingla"].includes(
        String(payload.source),
      ) &&
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null &&
      validGuest(payload.guest) &&
      ["link", "property"].includes(paymentMethod) &&
      (payload.sendEmail === undefined ||
        typeof payload.sendEmail === "boolean") &&
      (payload.sendSms === undefined || typeof payload.sendSms === "boolean") &&
      (paymentMethod === "property" || (sendEmail || sendSms)) &&
      (!sendEmail ||
        typeof (payload.guest as Record<string, unknown>).email === "string") &&
      (!sendSms ||
        typeof (payload.guest as Record<string, unknown>).phone === "string");
  }
  if (body.action === "rotate_staff_payment_link") {
    return typeof payload.groupId === "string" &&
      UUID.test(payload.groupId) &&
      typeof payload.sendEmail === "boolean" &&
      typeof payload.sendSms === "boolean";
  }
  if (body.action === "revoke_staff_payment_link") {
    return typeof payload.groupId === "string" &&
      UUID.test(payload.groupId) &&
      typeof payload.reason === "string" &&
      payload.reason.trim().length >= 3 &&
      payload.reason.trim().length <= 500;
  }
  if (
    body.action === "approve_request" ||
    body.action === "decline_request"
  ) {
    return typeof payload.groupId === "string" &&
      UUID.test(payload.groupId) &&
      validKey(payload.idempotencyKey) &&
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null;
  }
  if (body.action === "create_payment") {
    return typeof payload.groupId === "string" &&
      UUID.test(payload.groupId) &&
      validKey(payload.idempotencyKey) &&
      (
        payload.surface === undefined ||
        payload.surface === "native" ||
        payload.surface === "web"
      ) &&
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null;
  }
  if (body.action === "cancel_preview") {
    return typeof payload.groupId === "string" &&
      UUID.test(payload.groupId) &&
      Array.isArray(payload.selectedLineIds) &&
      payload.selectedLineIds.length >= 1 &&
      payload.selectedLineIds.length <= 50 &&
      payload.selectedLineIds.every((id) =>
        typeof id === "string" && UUID.test(id)
      ) &&
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null;
  }
  if (body.action === "cancel") {
    return typeof payload.previewId === "string" &&
      UUID.test(payload.previewId) &&
      typeof payload.previewHash === "string" &&
      /^[a-f0-9]{64}$/.test(payload.previewHash) &&
      validKey(payload.idempotencyKey) &&
      typeof payload.reason === "string" &&
      payload.reason.trim().length >= 3 &&
      payload.reason.trim().length <= 500;
  }
  if (body.action === "list_staff_groups") {
    return typeof payload.venueId === "string" && UUID.test(payload.venueId);
  }
  return typeof payload.groupId === "string" &&
    UUID.test(payload.groupId);
}

function errorResponse(error: RpcError, requestId: string): Response {
  const raw = error.message ?? "internal_error";
  const known = [
    "unauthorized",
    "forbidden",
    "stay_venue_not_found",
    "stay_offering_not_found",
    "stay_quote_not_found",
    "stay_group_not_found",
    "stay_invalid_payload",
    "stay_invalid_action",
    "stay_invalid_room_allocation",
    "stay_invalid_place_allocation",
    "stay_duplicate_cart_line",
    "stay_room_dates_must_match",
    "stay_date_outside_horizon",
    "stay_dependent_place_requires_room",
    "stay_reservations_unavailable",
    "stay_bank_not_ready",
    "stay_currency_mismatch",
    "stay_money_out_of_range",
    "stay_quote_expired",
    "stay_version_conflict",
    "stay_inventory_changed",
    "stay_invalid_transition",
    "stay_idempotency_conflict",
    "stay_rail_not_enabled",
    "stay_payment_not_found",
    "stay_payment_ambiguous",
    "stay_invalid_payment_link",
    "stay_payment_link_not_found",
    "stay_payment_link_expired",
    "stay_payment_link_not_actionable",
    "stay_cancel_preview_invalid",
    "stay_cancel_preview_expired",
  ].find((code) => raw.includes(code));
  const code = known ?? "internal_error";
  const status = code === "unauthorized"
    ? 401
    : code === "forbidden"
    ? 403
    : code.endsWith("_not_found")
    ? 404
    : [
        "stay_quote_expired",
        "stay_version_conflict",
        "stay_inventory_changed",
        "stay_invalid_transition",
        "stay_idempotency_conflict",
        "stay_reservations_unavailable",
        "stay_bank_not_ready",
        "stay_currency_mismatch",
        "stay_rail_not_enabled",
        "stay_payment_ambiguous",
      ].includes(code)
    ? 409
    : code === "internal_error"
    ? 500
    : 422;
  if (status === 500) {
    console.error(JSON.stringify({
      event: "stay_reservation_failure",
      code,
      dbCode: error.code ?? null,
      requestId,
    }));
  }
  return json(status, {
    kind: "error",
    code,
    message: status === 500
      ? "We couldn’t complete this Stay reservation. Try again."
      : code.replaceAll("_", " "),
    requestId,
  });
}

/**
 * issue #4420 wave 2 (D-S7) — the masked contact of a group the caller may
 * not read. Service role only, and only ever the mask ("g•••@example.com");
 * null (fall back to the ordinary refusal) when there is no service key, no
 * group or no address.
 */
/**
 * issue #4420 wave 2 (D-S7) — re-send a Stay booking's guest email to the
 * booking's OWN address (service role; at most once per group per ten
 * minutes, enforced in SQL). The caller is never told the address, only the
 * mask; nothing is sent to the caller.
 */
async function stayGroupResendLink(
  url: string,
  groupId: string,
  requestId: string,
  dependencies: StayReservationsDependencies,
): Promise<Response> {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!serviceKey) {
    return json(503, {
      kind: "error",
      code: "stay_resend_unavailable",
      message: "We couldn't resend the link right now.",
      requestId,
    });
  }
  const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
    createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as unknown as RpcClient;
  const { data, error } = await service.rpc(
    "issue_4420_stay_group_resend_link",
    { p_group_id: groupId },
  );
  if (error) {
    console.warn(JSON.stringify({ event: "stay_resend_link_failed", requestId }));
    return json(502, {
      kind: "error",
      code: "stay_resend_unavailable",
      message: "We couldn't resend the link right now.",
      requestId,
    });
  }
  if (typeof data !== "string" || !data.includes("•••@")) {
    return json(409, {
      kind: "error",
      code: "stay_resend_not_available",
      message: "This booking has no link to resend.",
      requestId,
    });
  }
  return json(200, { kind: "success", data: { maskedEmail: data }, requestId });
}

async function stayGroupOtherContact(
  url: string,
  groupId: unknown,
  requestId: string,
  dependencies: StayReservationsDependencies,
): Promise<Response | null> {
  if (typeof groupId !== "string" || !UUID.test(groupId)) return null;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!serviceKey) return null;
  const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
    createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as unknown as RpcClient;
  const { data, error } = await service.rpc(
    "issue_4420_stay_group_other_contact_view",
    { p_group_id: groupId },
  );
  if (error) {
    console.warn(JSON.stringify({
      event: "stay_group_other_contact_lookup_failed",
      requestId,
    }));
    return null;
  }
  const view = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : null;
  const masked = view?.masked_email;
  if (typeof masked !== "string" || !masked.includes("•••@")) return null;
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;
  return json(403, {
    kind: "error",
    code: "stay_group_other_contact",
    message: "This booking is under another email.",
    maskedEmail: masked,
    // What the recovery page may show a non-owner (never dates, rooms or
    // totals): the Stay, the brand (for "Ask … to change the email") and the
    // reference the host needs to find the booking.
    venueName: text(view?.venue_name),
    brandSlug: text(view?.brand_slug),
    brandName: text(view?.brand_name),
    publicReference: text(view?.public_reference),
    resendable: view?.resendable === true,
    requestId,
  });
}

export async function handleStayReservations(
  req: Request,
  dependencies: StayReservationsDependencies = {},
): Promise<Response> {
  const suppliedRequestId = req.headers.get("x-request-id");
  const requestId = suppliedRequestId && UUID.test(suppliedRequestId)
    ? suppliedRequestId
    : crypto.randomUUID();
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, {
      kind: "error",
      code: "method_not_allowed",
      requestId,
    });
  }
  const authHeader = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+.+$/i.test(authHeader)) {
    return json(401, {
      kind: "error",
      code: "unauthorized",
      message: "Sign in to reserve this Stay.",
      requestId,
    });
  }

  let body: unknown;
  try {
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
      return json(413, {
        kind: "error",
        code: "request_too_large",
        message: "This Stay cart is too large.",
        requestId,
      });
    }
    body = JSON.parse(rawBody);
  } catch {
    return json(400, {
      kind: "error",
      code: "invalid_json",
      message: "The request could not be read.",
      requestId,
    });
  }
  if (!validPayload(body)) {
    return json(422, {
      kind: "error",
      code: "invalid_request",
      message: "Check the Stay reservation details.",
      requestId,
    });
  }

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!url || !anonKey) {
    return json(500, {
      kind: "error",
      code: "internal_error",
      message: "Stay reservations are unavailable.",
      requestId,
    });
  }
  // Issue #1456 deployment-generation marker: no runtime behavior change. This
  // ensures the already-merged #1473 auth gate receives a fresh immutable bundle
  // after Supabase retained an older bundle behind a duplicate-deployment 409.
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  let authenticatedUserId: string | null = null;
  if (accessToken !== anonKey) {
    try {
      authenticatedUserId = dependencies.authenticateUser
        ? await dependencies.authenticateUser(url, anonKey, accessToken)
        : dependencies.createRpcClient
        ? "dependency-authenticated-user"
        : await (async () => {
          const authClient = createClient(url, anonKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          });
          const { data, error } = await authClient.auth.getUser(accessToken);
          return error ? null : data.user?.id ?? null;
        })();
    } catch {
      authenticatedUserId = null;
    }
  }
  if (!authenticatedUserId) {
    return json(401, {
      kind: "error",
      code: "unauthorized",
      message: "Sign in to reserve this Stay.",
      requestId,
    });
  }
  const client = dependencies.createRpcClient?.(
    url,
    anonKey,
    authHeader,
  ) ?? createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  }) as unknown as RpcClient;
  const payload = body.payload as Record<string, unknown>;

  if (body.action === "create_staff_group") {
    const paymentMethod = String(payload.paymentMethod);
    const minted = paymentMethod === "link" ? await mintPaymentLink() : null;
    const origin = minted ? paymentLinkOrigin() : null;
    if (minted && origin === null) {
      return json(500, {
        kind: "error",
        code: "internal_error",
        message: "Secure payment links are unavailable.",
        requestId,
      });
    }
    const { data, error } = await client.rpc(
      "issue_4188_create_staff_stay_group",
      {
        p_quote_id: payload.quoteId,
        p_idempotency_key: payload.idempotencyKey,
        p_guest: payload.guest,
        p_source: payload.source,
        p_expected_quote_version: body.expectedVersion,
        p_payment_method: paymentMethod,
        p_token_hash: minted?.tokenHash ?? null,
        p_send_email: payload.sendEmail === true,
        p_send_sms: payload.sendSms === true,
        p_link_expires_at: minted?.expiresAt ?? null,
        p_request_id: requestId,
      },
    );
    if (error) {
      await captureInventoryChangedAlert(
        error,
        payload,
        body.action,
        requestId,
        dependencies,
      );
      return errorResponse(error, requestId);
    }
    if (minted && origin) {
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      if (!serviceKey) {
        return json(500, {
          kind: "error",
          code: "internal_error",
          message:
            "The reservation was held, but its payment link could not be delivered.",
          requestId,
        });
      }
      const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
        createClient(url, serviceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        }) as unknown as RpcClient;
      const result = data && typeof data === "object"
        ? data as Record<string, unknown>
        : {};
      const groupId = typeof result.groupId === "string" ? result.groupId : "";
      if (!UUID.test(groupId)) {
        return json(500, {
          kind: "error",
          code: "internal_error",
          message:
            "The reservation was held, but its payment link could not be delivered.",
          requestId,
        });
      }
      const paymentLinkUrl = `${origin}/stay/pay/${minted.token}`;
      const delivery = await deliverStaffPaymentLink({
        groupId,
        guest: payload.guest as Record<string, unknown>,
        url: paymentLinkUrl,
        sendEmail: payload.sendEmail === true,
        sendSms: payload.sendSms === true,
        requestId,
        service,
        dependencies,
      });
      return json(200, {
        kind: "success",
        data: { ...result, paymentLinkUrl, paymentLinkDelivery: delivery },
        requestId,
      });
    }
    return json(200, { kind: "success", data, requestId });
  }

  if (body.action === "rotate_staff_payment_link") {
    const minted = await mintPaymentLink();
    const origin = paymentLinkOrigin();
    if (origin === null) {
      return json(500, {
        kind: "error",
        code: "internal_error",
        message: "Secure payment links are unavailable.",
        requestId,
      });
    }
    const { data, error } = await client.rpc(
      "issue_4188_rotate_staff_payment_link",
      {
        p_group_id: payload.groupId,
        p_token_hash: minted.tokenHash,
        p_expires_at: minted.expiresAt,
        p_send_email: payload.sendEmail,
        p_send_sms: payload.sendSms,
      },
    );
    if (error) return errorResponse(error, requestId);
    const result = data && typeof data === "object"
      ? data as Record<string, unknown>
      : {};
    const paymentLinkUrl = `${origin}/stay/pay/${minted.token}`;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!serviceKey) {
      return errorResponse({ message: "internal_error" }, requestId);
    }
    const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
      createClient(url, serviceKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      }) as unknown as RpcClient;
    const delivery = await deliverStaffPaymentLink({
      groupId: String(payload.groupId),
      guest: result.guest && typeof result.guest === "object"
        ? result.guest as Record<string, unknown>
        : {},
      url: paymentLinkUrl,
      sendEmail: payload.sendEmail === true,
      sendSms: payload.sendSms === true,
      requestId,
      service,
      dependencies,
    });
    return json(200, {
      kind: "success",
      data: { ...result, paymentLinkUrl, paymentLinkDelivery: delivery },
      requestId,
    });
  }

  if (body.action === "revoke_staff_payment_link") {
    const { data, error } = await client.rpc(
      "issue_4188_revoke_staff_payment_link",
      { p_group_id: payload.groupId, p_reason: payload.reason },
    );
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  if (body.action === "create_payment") {
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!serviceKey) {
      return json(500, {
        kind: "error",
        code: "internal_error",
        message: "Stay payments are unavailable.",
        requestId,
      });
    }
    const service = dependencies.createServiceRpcClient?.(
      url,
      serviceKey,
    ) ?? createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as unknown as RpcClient;
    const { data: prepared, error: prepareError } = await client.rpc(
      "issue_1389_prepare_payment",
      {
        p_group_id: payload.groupId,
        p_idempotency_key: payload.idempotencyKey,
        p_expected_group_version: body.expectedVersion,
        p_request_id: requestId,
      },
    );
    if (prepareError) {
      await captureInventoryChangedAlert(
        prepareError,
        payload,
        body.action,
        requestId,
        dependencies,
      );
      return errorResponse(prepareError, requestId);
    }
    const paymentSurface = payload.surface === "web" ? "web" : "native";

    let session: StayPaymentSession;
    try {
      session = await (
        dependencies.createPaymentSession ?? createStayPaymentSession
      )(
        prepared as PreparedStayPayment,
        String(payload.idempotencyKey),
      );
    } catch (providerError) {
      const providerCode = providerError instanceof Error
        ? providerError.message
        : String(providerError);
      if (
        providerCode === "stay_payment_already_pending" ||
        providerCode === "stay_payment_resume_unavailable"
      ) {
        return json(
          providerCode === "stay_payment_already_pending" ? 409 : 503,
          {
            kind: "error",
            code: providerCode,
            message: providerCode === "stay_payment_already_pending"
              ? "This payment is already in progress. Wait for confirmation before trying again."
              : "The existing payment could not be reopened. Try again shortly.",
            requestId,
          },
        );
      }
      const attemptId = String(
        (prepared as PreparedStayPayment)?.attemptId ?? "",
      );
      if (UUID.test(attemptId)) {
        await service.rpc("issue_1389_record_payment_create_failure", {
          p_attempt_id: attemptId,
          p_failure_code: "provider_create_ambiguous",
          p_ambiguous: true,
        });
      }
      console.error(JSON.stringify({
        event: "stay_payment_provider_create_failed",
        requestId,
        message: providerCode,
      }));
      return json(502, {
        kind: "error",
        code: "stay_payment_ambiguous",
        message:
          "We couldn’t confirm the payment session. No retry will be made automatically.",
        requestId,
      });
    }
    const { error: bindError } = await service.rpc(
      "issue_1389_bind_payment_attempt",
      {
        p_attempt_id: session.attemptId,
        p_provider_payment_ref: session.providerPaymentRef,
        p_provider_charge_ref: null,
        p_request_id: requestId,
      },
    );
    if (bindError) {
      await service.rpc("issue_1389_record_payment_create_failure", {
        p_attempt_id: session.attemptId,
        p_failure_code: "provider_binding_ambiguous",
        p_ambiguous: true,
      });
      return errorResponse(bindError, requestId);
    }
    console.info(JSON.stringify({
      event: "stay_payment_session_ready",
      provider: session.provider,
      surface: paymentSurface,
      requestId,
    }));
    return json(200, { kind: "success", data: session, requestId });
  }

  if (body.action === "cancel_preview") {
    const { data, error } = await client.rpc("issue_4188_cancel_preview", {
      p_group_id: payload.groupId,
      p_selected_line_ids: payload.selectedLineIds,
      p_expected_group_version: body.expectedVersion,
      p_request_id: requestId,
    });
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  if (body.action === "cancel") {
    const { data, error } = await client.rpc("issue_4188_cancel", {
      p_preview_id: payload.previewId,
      p_preview_hash: payload.previewHash,
      p_idempotency_key: payload.idempotencyKey,
      p_reason: payload.reason,
      p_request_id: requestId,
    });
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  if (body.action === "list_staff_groups") {
    const { data, error } = await client.rpc(
      "issue_1426_list_staff_stay_reservations",
      { p_venue_id: payload.venueId },
    );
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  if (body.action === "get_staff_group") {
    const { data, error } = await client.rpc(
      "issue_1426_staff_group_projection",
      { p_group_id: payload.groupId },
    );
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  if (
    body.action === "approve_request" || body.action === "decline_request"
  ) {
    const { data, error } = await client.rpc("issue_1426_manage_request", {
      p_action: body.action,
      p_group_id: payload.groupId,
      p_expected_version: body.expectedVersion,
      p_idempotency_key: payload.idempotencyKey,
      p_request_id: requestId,
    });
    if (error) return errorResponse(error, requestId);
    return json(200, { kind: "success", data, requestId });
  }

  // issue #4420 wave 2 (D-S7) — authorised exactly like get_group's
  // other-contact answer: only a signed-in caller whose own read of this
  // booking is refused as "forbidden" (not the booking's contact) may ask for
  // the link to be re-sent, and it goes to the booking's own address.
  if (body.action === "resend_guest_link") {
    const own = await client.rpc("biz_manage_stay_reservation", {
      p_action: "get_group",
      p_payload: { groupId: payload.groupId },
      p_expected_version: null,
      p_request_id: requestId,
    });
    if (!own.error) {
      return json(409, {
        kind: "error",
        code: "stay_group_already_yours",
        message: "This booking is already on your account.",
        requestId,
      });
    }
    if (!(own.error.message ?? "").includes("forbidden")) {
      return errorResponse(own.error, requestId);
    }
    return stayGroupResendLink(url, payload.groupId as string, requestId, dependencies);
  }

  const { data, error } = await client.rpc("biz_manage_stay_reservation", {
    p_action: body.action,
    p_payload: body.payload,
    p_expected_version: body.expectedVersion ?? null,
    p_request_id: requestId,
  });
  if (error) {
    await captureInventoryChangedAlert(
      error,
      payload,
      body.action ?? "unknown",
      requestId,
      dependencies,
    );
    // issue #4420 wave 2 (D-S7) — a signed-in guest who is not this
    // booking's contact gets told whose (masked) email it is under, so the
    // page can offer "Sign in as …" instead of a dead "not found".
    if (body.action === "get_group" && (error.message ?? "").includes("forbidden")) {
      const other = await stayGroupOtherContact(
        url,
        payload.groupId,
        requestId,
        dependencies,
      );
      if (other !== null) return other;
    }
    return errorResponse(error, requestId);
  }

  if (body.action === "create_group") {
    const projection = data && typeof data === "object"
      ? data as Record<string, unknown>
      : {};
    const groupId =
      typeof projection.groupId === "string" && UUID.test(projection.groupId)
        ? projection.groupId
        : null;
    const match = payload.adMatchData && typeof payload.adMatchData === "object"
      ? payload.adMatchData as Record<string, unknown>
      : {};
    if (groupId) {
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      if (serviceKey) {
        const service =
          dependencies.createServiceRpcClient?.(url, serviceKey) ??
            createClient(url, serviceKey, {
              auth: { autoRefreshToken: false, persistSession: false },
            }) as unknown as RpcClient;
        const forwardedFor =
          req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
        const userAgent = typeof match.clientUserAgent === "string"
          ? match.clientUserAgent
          : req.headers.get("user-agent");
        const { error: contextError } = await service.rpc(
          "issue_3697_set_stay_ad_context",
          {
            p_group_id: groupId,
            p_context: {
              ...match,
              clientIpAddress: forwardedFor,
              clientUserAgent: userAgent,
            },
          },
        );
        if (contextError) {
          console.warn(JSON.stringify({
            event: "stay_ad_context_persist_failed",
            requestId,
          }));
        }
      }
    }
  }

  console.info(JSON.stringify({
    event: "stay_reservation_action",
    action: body.action,
    requestId,
  }));
  // #4490 Explorer W1: the signed-in /stay page still offers the app (spec 06
  // W1 web item 1). The caller's own read above already proved access; the
  // claim link is minted with the service client while VENUE_APP_HANDOFF is
  // on (kind stay_group), else { shortUrl: null, code: null }.
  if (
    body.action === "get_group" && data && typeof data === "object" &&
    !Array.isArray(data)
  ) {
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    let claim: VenueClaim = NO_VENUE_CLAIM;
    if (serviceKey && typeof payload.groupId === "string") {
      const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
        createClient(url, serviceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        }) as unknown as RpcClient;
      claim = await venueClaimFor(
        service as unknown as ClaimLinkAdmin,
        await venueFlagOn(service, "VENUE_APP_HANDOFF"),
        "stay_group",
        payload.groupId,
      );
    }
    return json(200, {
      kind: "success",
      data: withClaim(data, claim),
      requestId,
    });
  }
  return json(200, { kind: "success", data, requestId });
}

if (import.meta.main) {
  Deno.serve((req) => handleStayReservations(req));
}
