import {
  isSecureStoreAvailable,
  secureDeleteItem,
  secureGetItem,
  secureSetItem,
} from "../lib/secureStoreSafe";
import { supabase } from "../services/supabase";
import { activationSessionNow, claimActivationSafely, type ActivationSession } from "../services/activationClaim";
import { CHECKOUT_PAYMENT_MISMATCH_MESSAGE } from "./checkoutErrorMessages";
import { extractFunctionError } from "../utils/edgeFunctionError";
import type { TicketCheckoutReview } from "@mingla/offering-rendering/discountQuote";

export const NATIVE_CHECKOUT_PENDING_TITLE = "Confirming payment";
export const NATIVE_CHECKOUT_PENDING_BODY =
  "You can leave this screen. We’ll update the booking as soon as the payment provider confirms it.";
export const NATIVE_CHECKOUT_SUCCESS_TITLE = "You’re booked";

// SecureStore keys may only contain letters, digits, ".", "-" and "_" (#3978).
const RECOVERY_KEY = "mingla_checkout_recovery_v1";
const RECOVERY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 1024;

export type NativeCheckoutRecoveryProvider = "stripe" | "paystack";

export interface NativeCheckoutRecoveryPointer {
  version: 1;
  checkoutSessionId: string;
  buyerStatusToken: string;
  accountId: string;
  eventId: string;
  provider: NativeCheckoutRecoveryProvider;
  createdAt: number;
  expiresAt: number;
}

export type NativeCheckoutOutcome =
  | {
      outcome: "succeeded";
      orderId: string;
      provider?: NativeCheckoutPurchaseProvider;
      title?: string;
      recovered?: boolean;
      attachedToAccount?: boolean;
    }
  | {
      outcome: "pending";
      title: typeof NATIVE_CHECKOUT_PENDING_TITLE;
      message: typeof NATIVE_CHECKOUT_PENDING_BODY;
      recovered?: boolean;
    }
  | { outcome: "canceled"; recovered?: boolean; retryable?: boolean }
  | {
      outcome: "review";
      review: TicketCheckoutReview;
    }
  | {
      outcome: "failed";
      message: string;
      token?: string | null;
      recovered?: boolean;
      /** Server-authoritative permission to create a fresh checkout attempt. */
      retryable?: boolean;
    };

type ConfirmationResponse = {
  status?: string;
  order?: {
    orderId?: string;
    tickets?: unknown[];
    totalCents?: number;
    currency?: string;
    attachedToAccount?: boolean;
  } | null;
  error?: string;
};

type ReconcileSource = "payment_completed" | "payment_canceled" | "recovery";

const reportedPurchaseOrders = new Set<string>();
const reportedRecoverySessions = new Set<string>();
const reportedPendingSessions = new Set<string>();

const ANALYTICS_SURFACE = "consumer_app";

const captureNativeCheckoutAnalytics = (
  event: string,
  properties: Record<string, string | boolean | number>,
): void => {
  try {
    // Keep the optional analytics SDK out of the payment flow's eager module
    // graph. This is the same fixed-path lazy rail used by auth cleanup.
    const { postHogService } =
      require("../services/postHogService") as typeof import("../services/postHogService");
    postHogService.capture(event, properties);
  } catch {
    // Analytics must never change payment or recovery truth.
  }
};

const isBoundedString = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

export const parseNativeCheckoutRecoveryPointer = (
  raw: string | null,
): NativeCheckoutRecoveryPointer | null => {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "version",
    "checkoutSessionId",
    "buyerStatusToken",
    "accountId",
    "eventId",
    "provider",
    "createdAt",
    "expiresAt",
  ]);
  if (Object.keys(row).some((key) => !allowedKeys.has(key))) return null;
  if (
    row.version !== 1 ||
    !isBoundedString(row.checkoutSessionId, 128) ||
    !isBoundedString(row.buyerStatusToken, MAX_TOKEN_LENGTH) ||
    !isBoundedString(row.accountId, 128) ||
    !isBoundedString(row.eventId, 128) ||
    (row.provider !== "stripe" && row.provider !== "paystack") ||
    typeof row.createdAt !== "number" ||
    !Number.isFinite(row.createdAt) ||
    typeof row.expiresAt !== "number" ||
    !Number.isFinite(row.expiresAt) ||
    row.expiresAt <= row.createdAt ||
    row.expiresAt - row.createdAt > RECOVERY_TTL_MS
  ) {
    return null;
  }
  return row as unknown as NativeCheckoutRecoveryPointer;
};

export const createNativeCheckoutRecoveryPointer = (input: {
  checkoutSessionId: string;
  buyerStatusToken: string;
  accountId: string;
  eventId: string;
  provider?: NativeCheckoutRecoveryProvider;
  now?: number;
}): NativeCheckoutRecoveryPointer => {
  const createdAt = input.now ?? Date.now();
  return {
    version: 1,
    checkoutSessionId: input.checkoutSessionId,
    buyerStatusToken: input.buyerStatusToken,
    accountId: input.accountId,
    eventId: input.eventId,
    provider: input.provider ?? "stripe",
    createdAt,
    expiresAt: createdAt + RECOVERY_TTL_MS,
  };
};

/**
 * issue #3281 (bundle 6d) — every read, write and delete of the recovery key
 * runs one at a time. A compare-and-delete (`clearNativeCheckoutRecoveryFor`)
 * is a read then a delete; without this, a newer checkout's write landing
 * between them would be deleted, losing its restart recovery.
 */
let recoveryKeyQueue: Promise<unknown> = Promise.resolve();
const onRecoveryKey = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = recoveryKeyQueue.then(operation, operation);
  recoveryKeyQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

export const persistNativeCheckoutRecovery = (
  pointer: NativeCheckoutRecoveryPointer,
): Promise<boolean> =>
  onRecoveryKey(async () => {
    if (!isSecureStoreAvailable()) return false;
    try {
      await secureSetItem(RECOVERY_KEY, JSON.stringify(pointer));
      return true;
    } catch {
      return false;
    }
  });

export const isNativeCheckoutRecoveryAvailable = (): boolean =>
  isSecureStoreAvailable();

export const readNativeCheckoutRecovery = (): Promise<
  NativeCheckoutRecoveryPointer | null
> =>
  onRecoveryKey(async () => {
    try {
      const raw = await secureGetItem(RECOVERY_KEY);
      const parsed = parseNativeCheckoutRecoveryPointer(raw);
      if (
        raw !== null &&
        (parsed === null || parsed.expiresAt <= Date.now())
      ) {
        await secureDeleteItem(RECOVERY_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });

export const clearNativeCheckoutRecovery = (): Promise<void> =>
  onRecoveryKey(async () => {
    try {
      await secureDeleteItem(RECOVERY_KEY);
    } catch {
      // Secure-store failure cannot be allowed to break sign-out or confirmation.
    }
  });

/**
 * issue #3281 (bundle 6d) — delete the recovery pointer ONLY if it is for this
 * checkout. The pointer is one SecureStore key per device, so a continuation
 * that outlived a sign-out (or any other checkout) must never delete a newer
 * checkout's pointer. Sign-out itself uses `purgeNativeCheckoutRecovery`.
 */
export const clearNativeCheckoutRecoveryFor = (
  checkoutSessionId: string,
): Promise<void> =>
  onRecoveryKey(async () => {
    try {
      const parsed = parseNativeCheckoutRecoveryPointer(
        await secureGetItem(RECOVERY_KEY),
      );
      if (parsed !== null && parsed.checkoutSessionId !== checkoutSessionId) {
        return;
      }
      await secureDeleteItem(RECOVERY_KEY);
    } catch {
      // Secure-store failure cannot be allowed to break confirmation.
    }
  });

export const purgeNativeCheckoutRecovery = async (): Promise<void> => {
  await clearNativeCheckoutRecovery();
  // #4490 Explorer W4 (Constitution rule 6): sign-out also deletes the venue
  // checkout pointer (its own key, below).
  await clearVenueCheckoutRecovery();
  reportedPurchaseOrders.clear();
  reportedRecoverySessions.clear();
  reportedPendingSessions.clear();
};

// ═══════════════════════════════════════════════════════════════════════════
// #4490 Explorer W4 — the venue checkout recovery pointer (spec 06 W4 rule 4).
//
// Its OWN SecureStore key and its OWN strict parser: the ticket pointer above
// accepts one fixed shape and rejects extra fields, and is untouched. The
// venue pointer carries ids and an expiry only: no token, no URL, no amount,
// no name or email. It is written before the payment page opens, read on app
// start and on Purchases focus (`venueOfferCheckoutRunner`), cleared on a
// confirmed / failed / expired answer, and deleted on sign-out
// (`purgeNativeCheckoutRecovery`).
// ═══════════════════════════════════════════════════════════════════════════

const VENUE_RECOVERY_KEY = "mingla_venue_checkout_recovery_v1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type VenueCheckoutRecoveryKind = "venue_offer" | "venue_membership";

export interface VenueCheckoutRecoveryPointer {
  version: 1;
  kind: VenueCheckoutRecoveryKind;
  /** The booking group id (offer) or the subscription id (plan). */
  id: string;
  accountId: string;
  provider: NativeCheckoutRecoveryProvider;
  createdAt: number;
  expiresAt: number;
}

const VENUE_POINTER_KEYS: ReadonlySet<string> = new Set([
  "version",
  "kind",
  "id",
  "accountId",
  "provider",
  "createdAt",
  "expiresAt",
]);

export const parseVenueCheckoutRecoveryPointer = (
  raw: string | null,
): VenueCheckoutRecoveryPointer | null => {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !VENUE_POINTER_KEYS.has(key))) return null;
  if (
    row.version !== 1 ||
    (row.kind !== "venue_offer" && row.kind !== "venue_membership") ||
    typeof row.id !== "string" ||
    !UUID_RE.test(row.id) ||
    !isBoundedString(row.accountId, 128) ||
    (row.provider !== "stripe" && row.provider !== "paystack") ||
    typeof row.createdAt !== "number" ||
    !Number.isFinite(row.createdAt) ||
    typeof row.expiresAt !== "number" ||
    !Number.isFinite(row.expiresAt) ||
    row.expiresAt <= row.createdAt ||
    row.expiresAt - row.createdAt > RECOVERY_TTL_MS
  ) {
    return null;
  }
  return row as unknown as VenueCheckoutRecoveryPointer;
};

/**
 * The pointer for one payment. `expiresAt` is the booking's `holdUntil`,
 * capped by the 24-hour TTL (no hold, e.g. a balance or a plan month: the
 * TTL). Null when the hold has already run out (nothing left to recover).
 */
export const createVenueCheckoutRecoveryPointer = (input: {
  kind: VenueCheckoutRecoveryKind;
  id: string;
  accountId: string;
  provider: NativeCheckoutRecoveryProvider;
  holdUntil: string | null;
  now?: number;
}): VenueCheckoutRecoveryPointer | null => {
  const createdAt = input.now ?? Date.now();
  const cap = createdAt + RECOVERY_TTL_MS;
  const hold = input.holdUntil === null ? Number.NaN : Date.parse(input.holdUntil);
  const expiresAt = Number.isFinite(hold) ? Math.min(hold, cap) : cap;
  if (expiresAt <= createdAt) return null;
  return {
    version: 1,
    kind: input.kind,
    id: input.id,
    accountId: input.accountId,
    provider: input.provider,
    createdAt,
    expiresAt,
  };
};

export const persistVenueCheckoutRecovery = (
  pointer: VenueCheckoutRecoveryPointer,
): Promise<boolean> =>
  onRecoveryKey(async () => {
    if (!isSecureStoreAvailable()) return false;
    try {
      await secureSetItem(VENUE_RECOVERY_KEY, JSON.stringify(pointer));
      return true;
    } catch {
      return false;
    }
  });

/** The live pointer; an unreadable or expired one is deleted and reads as none. */
export const readVenueCheckoutRecovery = (
  now: number = Date.now(),
): Promise<VenueCheckoutRecoveryPointer | null> =>
  onRecoveryKey(async () => {
    try {
      const raw = await secureGetItem(VENUE_RECOVERY_KEY);
      const parsed = parseVenueCheckoutRecoveryPointer(raw);
      if (raw !== null && (parsed === null || parsed.expiresAt <= now)) {
        await secureDeleteItem(VENUE_RECOVERY_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });

export const clearVenueCheckoutRecovery = (): Promise<void> =>
  onRecoveryKey(async () => {
    try {
      await secureDeleteItem(VENUE_RECOVERY_KEY);
    } catch {
      // Secure-store failure cannot be allowed to break sign-out or confirmation.
    }
  });

/** Delete the venue pointer ONLY if it is for this booking or plan. */
export const clearVenueCheckoutRecoveryFor = (id: string): Promise<void> =>
  onRecoveryKey(async () => {
    try {
      const parsed = parseVenueCheckoutRecoveryPointer(
        await secureGetItem(VENUE_RECOVERY_KEY),
      );
      if (parsed !== null && parsed.id !== id) return;
      await secureDeleteItem(VENUE_RECOVERY_KEY);
    } catch {
      // Secure-store failure cannot be allowed to break confirmation.
    }
  });

export type NativePurchaseAnalyticsInput = {
  orderId: string;
  eventId: string;
  provider: NativeCheckoutPurchaseProvider;
  recovered: boolean;
  totalCents?: number;
  currency?: string;
  /** #4912 — who bought, taken when the checkout (or recovery) started. */
  claimSession?: ActivationSession | null;
};

export type NativeCheckoutPurchaseProvider = "free" | "stripe" | "paystack";

export const claimNativePurchaseCompleted = (orderId: string): boolean => {
  if (!isBoundedString(orderId, 128) || reportedPurchaseOrders.has(orderId)) {
    return false;
  }
  reportedPurchaseOrders.add(orderId);
  return true;
};

export const nativePurchaseAnalyticsProperties = (
  input: Omit<NativePurchaseAnalyticsInput, "orderId">,
): Record<string, string | boolean | number> => {
  const properties: Record<string, string | boolean | number> = {
    event_id: input.eventId.slice(0, 128),
    provider: input.provider,
    surface: ANALYTICS_SURFACE,
    recovered: input.recovered,
  };
  if (
    typeof input.totalCents === "number" &&
    Number.isFinite(input.totalCents) &&
    input.totalCents >= 0
  ) {
    properties.value = Math.round(input.totalCents) / 100;
  }
  const currency = input.currency?.trim().toUpperCase() ?? "";
  if (/^[A-Z]{3}$/.test(currency)) properties.currency = currency;
  return properties;
};

export const captureNativePurchaseCompleted = (
  input: NativePurchaseAnalyticsInput,
): boolean => {
  if (!claimNativePurchaseCompleted(input.orderId)) return false;
  captureNativeCheckoutAnalytics(
    "purchase_completed",
    nativePurchaseAnalyticsProperties(input),
  );
  // #4912 — a first ticket, paid or free (contract v2 answers provider
  // "free"), can be the person's activation.
  claimActivationSafely("ticket", { event_id: input.eventId }, input.claimSession ?? null);
  return true;
};

const capturePurchaseOnce = (
  pointer: NativeCheckoutRecoveryPointer,
  orderId: string,
  recovered: boolean,
  totalCents: number | undefined,
  currency: string | undefined,
  claimSession: ActivationSession | null,
): void => {
  captureNativePurchaseCompleted({
    orderId,
    eventId: pointer.eventId,
    provider: pointer.provider,
    recovered,
    totalCents,
    currency,
    claimSession,
  });
};

const captureRecoveryOnce = (
  pointer: NativeCheckoutRecoveryPointer,
  outcome: "succeeded" | "pending" | "failed",
): void => {
  if (reportedRecoverySessions.has(pointer.checkoutSessionId)) return;
  reportedRecoverySessions.add(pointer.checkoutSessionId);
  captureNativeCheckoutAnalytics("checkout_recovered", {
    event_id: pointer.eventId,
    provider: pointer.provider,
    surface: ANALYTICS_SURFACE,
    outcome,
  });
};

const pendingOutcome = (recovered: boolean): NativeCheckoutOutcome => ({
  outcome: "pending",
  title: NATIVE_CHECKOUT_PENDING_TITLE,
  message: NATIVE_CHECKOUT_PENDING_BODY,
  recovered,
});

const capturePendingOnce = (
  pointer: NativeCheckoutRecoveryPointer,
  reason: "confirmation_unavailable" | "order_not_finalized" | "provider_pending",
): void => {
  if (reportedPendingSessions.has(pointer.checkoutSessionId)) return;
  reportedPendingSessions.add(pointer.checkoutSessionId);
  captureNativeCheckoutAnalytics("checkout_pending", {
    event_id: pointer.eventId,
    provider: pointer.provider,
    surface: ANALYTICS_SURFACE,
    outcome: reason,
  });
};

const recoveryAttentionOutcome = (
  recovered: boolean,
  token: string | null,
): NativeCheckoutOutcome => ({
  outcome: "failed",
  message:
    "We can’t securely recover this payment. Contact support before trying again.",
  token,
  recovered,
  retryable: false,
});

export const reconcileNativeCheckout = async (
  pointer: NativeCheckoutRecoveryPointer,
  source: ReconcileSource,
): Promise<NativeCheckoutOutcome> => {
  // #4912 — the order's buyer (see claimActivation): the claim is made only
  // while they are the one signed in.
  const claimSession = activationSessionNow(pointer.accountId);
  let data: ConfirmationResponse | null = null;
  let error: unknown = null;
  try {
    ({ data, error } = await supabase.functions.invoke<ConfirmationResponse>(
      pointer.provider === "paystack"
        ? "ticket-checkout-status"
        : "ticket-checkout-confirm",
      {
        body: {
          checkoutSessionId: pointer.checkoutSessionId,
          buyerStatusToken: pointer.buyerStatusToken,
        },
      },
    ));
  } catch {
    error = new Error("confirmation_unavailable");
  }

  const recovered = source === "recovery";
  if (error !== null) {
    const status =
      (error as { context?: { status?: number } })?.context?.status ?? null;
    if (
      typeof status === "number" &&
      status >= 400 &&
      status < 500 &&
      status !== 429
    ) {
      const extracted = await extractFunctionError(error, "");
      const token = extracted.length > 0 && extracted.length <= 128
        ? extracted
        : null;
      if (recovered) captureRecoveryOnce(pointer, "failed");
      await clearNativeCheckoutRecoveryFor(pointer.checkoutSessionId);
      if (status === 409 || token === "checkout_unavailable") {
        return {
          outcome: "failed",
          message:
            "This payment needs attention. Don’t try again. Contact support if it does not update.",
          token: token ?? "checkout_unavailable",
          recovered,
          retryable: false,
        };
      }
      return recoveryAttentionOutcome(recovered, token);
    }
    if (recovered) captureRecoveryOnce(pointer, "pending");
    capturePendingOnce(pointer, "confirmation_unavailable");
    return pendingOutcome(recovered);
  }
  if (data === null) {
    if (recovered) captureRecoveryOnce(pointer, "pending");
    capturePendingOnce(pointer, "confirmation_unavailable");
    return pendingOutcome(recovered);
  }

  const orderId = data.order?.orderId;
  const ticketCount = Array.isArray(data.order?.tickets)
    ? data.order.tickets.length
    : 0;
  if (
    data.status === "paid" &&
    typeof orderId === "string" &&
    orderId.length > 0 &&
    ticketCount > 0
  ) {
    if (recovered) {
      capturePurchaseOnce(
        pointer,
        orderId,
        true,
        data.order?.totalCents,
        data.order?.currency,
        claimSession,
      );
    }
    if (recovered) captureRecoveryOnce(pointer, "succeeded");
    await clearNativeCheckoutRecoveryFor(pointer.checkoutSessionId);
    return {
      outcome: "succeeded",
      orderId,
      provider: pointer.provider,
      title: NATIVE_CHECKOUT_SUCCESS_TITLE,
      recovered,
      ...(typeof data.order?.attachedToAccount === "boolean"
        ? { attachedToAccount: data.order.attachedToAccount }
        : {}),
    };
  }

  if (data.error === "checkout_unavailable") {
    if (recovered) captureRecoveryOnce(pointer, "failed");
    await clearNativeCheckoutRecoveryFor(pointer.checkoutSessionId);
    return {
      outcome: "failed",
      message:
        "This payment needs attention. Don’t try again. Contact support if it does not update.",
      token: "checkout_unavailable",
      recovered,
      retryable: false,
    };
  }

  // issue #3281 (bundle 6e) — Paystack took a different amount or currency
  // than this order: money moved and the server failed the session. Never
  // "try again": that invites a second payment.
  if (data.error === "paystack_payment_mismatch") {
    if (recovered) captureRecoveryOnce(pointer, "failed");
    await clearNativeCheckoutRecoveryFor(pointer.checkoutSessionId);
    captureNativeCheckoutAnalytics("checkout_failed", {
      event_id: pointer.eventId,
      provider: pointer.provider,
      surface: ANALYTICS_SURFACE,
      outcome: "payment_mismatch",
    });
    return {
      outcome: "failed",
      message: CHECKOUT_PAYMENT_MISMATCH_MESSAGE,
      token: "paystack_payment_mismatch",
      recovered,
      retryable: false,
    };
  }

  if (data.status === "failed" || data.status === "expired") {
    if (recovered) captureRecoveryOnce(pointer, "failed");
    await clearNativeCheckoutRecoveryFor(pointer.checkoutSessionId);
    if (source === "payment_canceled") {
      captureNativeCheckoutAnalytics("checkout_provider_cancelled", {
        event_id: pointer.eventId,
        provider: pointer.provider,
        surface: ANALYTICS_SURFACE,
      });
      return { outcome: "canceled", recovered, retryable: true };
    }
    captureNativeCheckoutAnalytics("checkout_failed", {
      event_id: pointer.eventId,
      provider: pointer.provider,
      surface: ANALYTICS_SURFACE,
      outcome: data.status === "expired" ? "expired" : "payment_not_completed",
    });
    return {
      outcome: "failed",
      message:
        data.status === "expired"
          ? "This payment session expired. Review your booking and try again."
          : "Payment wasn’t completed. Review your booking and try again.",
      token: data.error ?? null,
      recovered,
      retryable: true,
    };
  }

  if (recovered) captureRecoveryOnce(pointer, "pending");
  capturePendingOnce(
    pointer,
    data.status === "paid" ? "order_not_finalized" : "provider_pending",
  );
  return pendingOutcome(recovered);
};

export const recoverNativeCheckout = async (input: {
  accountId: string;
  eventId: string;
}): Promise<NativeCheckoutOutcome | null> => {
  const pointer = await readNativeCheckoutRecovery();
  if (
    pointer === null ||
    pointer.accountId !== input.accountId ||
    pointer.eventId !== input.eventId
  ) {
    return null;
  }
  return reconcileNativeCheckout(pointer, "recovery");
};
