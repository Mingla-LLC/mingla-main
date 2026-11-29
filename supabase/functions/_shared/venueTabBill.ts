/**
 * Issue #3645 — a tab whose bill never reached the guest's phone goes back to
 * `open`, and a bill only goes out on a tab that is still `settling`.
 *
 * `biz_venue_tab_close(session, 'bill_to_phone')` moves the tab to `settling`
 * and venue-order-staff then mints one settlement order and bills it. Every
 * refusal after that call (a name the waiter forgot, a total under the
 * provider minimum, an account that is not ready, a provider that failed to
 * start the payment, a throw) used to leave the tab at `settling` with no bill
 * anywhere, so the pad showed a tab nobody could add a round to.
 *
 * The two RPCs live in the #3645 migration. The edge deploys on merge and the
 * migration is applied by hand later, so both are optional here: a missing
 * reopen RPC is logged and skipped (today's behaviour), and a missing send-bill
 * RPC falls back to the PostgREST reprice, now checked to have changed exactly
 * one row. Deps are injected so this is testable without serving the function.
 */
import { jsonResponse } from "./ticketCheckout.ts";
import { venueOrderErrorCopy } from "./venueOrderPricing.ts";

// deno-lint-ignore no-explicit-any
type ServiceClient = any;

type Log = (message: string, detail?: unknown) => void;

export const REOPEN_UNSENT_TAB_BILL_RPC = "issue_3645_reopen_unsent_tab_bill";
export const TAB_SEND_BILL_RPC = "issue_3645_tab_send_bill";

/**
 * What may be logged from a database or thrown error: its code and message,
 * never `details` or `hint`. A CHECK violation's `details` is the failing row,
 * and on a reprice that row carries the guest's name, email and phone.
 */
export function safeErrorLog(
  error: unknown,
): { code: string | null; message: string } {
  if (error === null || typeof error !== "object") {
    return { code: null, message: String(error) };
  }
  const e = error as { code?: unknown; message?: unknown };
  return {
    code: typeof e.code === "string" ? e.code : null,
    message: typeof e.message === "string" ? e.message : "unknown error",
  };
}

/**
 * True only when the CALLED function is not there yet (the migration is not
 * applied): PGRST202 from PostgREST's schema cache, or a 42883 / "does not
 * exist" whose message names `rpcName`. A 42883 raised INSIDE the function for
 * some other function it calls is a real failure, never a reason to fall back.
 */
export function isMissingRpcError(error: unknown, rpcName: string): boolean {
  if (error === null || typeof error !== "object") return false;
  const e = error as { code?: unknown; message?: unknown };
  if (e.code === "PGRST202") return true;
  const message = typeof e.message === "string" ? e.message : "";
  if (!message.includes(rpcName)) return false;
  return e.code === "42883" ||
    /could not find the function/i.test(message) ||
    /does not exist/i.test(message);
}

/**
 * Reopen a `settling` bill_to_phone tab that has no bill out. Never throws:
 * the caller is already answering with a refusal and that answer must reach
 * the pad. The RPC itself decides whether the tab may reopen.
 */
export async function reopenUnsentTabBill(
  client: ServiceClient,
  sessionId: string,
  log: Log = console.error,
): Promise<void> {
  try {
    const { data, error } = await client.rpc(REOPEN_UNSENT_TAB_BILL_RPC, {
      p_session_id: sessionId,
    });
    if (error) {
      log(
        isMissingRpcError(error, REOPEN_UNSENT_TAB_BILL_RPC)
          ? "[venue-order-staff] tab reopen skipped: migration not applied"
          : "[venue-order-staff] tab reopen failed",
        safeErrorLog(error),
      );
      return;
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (result.reopened !== true && result.reason !== "not_settling") {
      log("[venue-order-staff] tab left settling", {
        reopened: result.reopened ?? null,
        reason: typeof result.reason === "string" ? result.reason : null,
      });
    }
  } catch (err) {
    log("[venue-order-staff] tab reopen threw", safeErrorLog(err));
  }
}

/**
 * Run everything after a successful bill_to_phone `biz_venue_tab_close`. A
 * response of 400 or above, or a throw, reopens the tab and still answers with
 * the ORIGINAL refusal (a throw answers 500 `internal_error`). A 2xx never
 * reopens: the bill is out.
 */
export async function withUnsentTabBillReopen(
  client: ServiceClient,
  sessionId: string,
  run: () => Promise<Response>,
  log: Log = console.error,
): Promise<Response> {
  let response: Response;
  try {
    response = await run();
  } catch (err) {
    log("[venue-order-staff] tab bill threw", safeErrorLog(err));
    response = jsonResponse(
      {
        error: "internal_error",
        message: venueOrderErrorCopy("internal_error", "staff"),
      },
      500,
    );
  }
  if (response.status >= 400) {
    await reopenUnsentTabBill(client, sessionId, log);
  }
  return response;
}

export type VenueOrderRepriceRefusal =
  | "tab_bill_not_sendable"
  | "tab_bill_failed"
  | "transition_not_allowed"
  | "order_total_invalid";

export type VenueOrderRepriceResult =
  | { ok: true }
  | { ok: false; code: VenueOrderRepriceRefusal };

/**
 * The staff code for an `issue_3645_tab_send_bill` refusal.
 *   tab_not_settling, order_busy, order_not_sendable, totals_changed (and
 *     anything unknown): the tab moved on, refresh and try again.
 *   order_failed: the tab's last bill failed on the Mingla rail; it is not
 *     sent again, and staff check with the guest before taking payment.
 *   invalid_reprice: this function sent a bad payload (a programming error),
 *     not a tab that changed.
 */
export function tabSendBillRefusalCode(reason: unknown): VenueOrderRepriceRefusal {
  switch (reason) {
    case "order_failed":
      return "tab_bill_failed";
    case "invalid_reprice":
      return "order_total_invalid";
    case "tab_not_settling":
    case "order_busy":
    case "order_not_sendable":
    case "totals_changed":
      return "tab_bill_not_sendable";
    default:
      return "tab_bill_not_sendable";
  }
}

/**
 * Move a pending order onto the Mingla rail with one write, before any
 * provider call. `reprice` is the column map (it includes `subtotal_cents`).
 *
 * Tab path (`sessionId` set): `issue_3645_tab_send_bill` locks the session and
 * the order and writes only while the tab is still `settling`; `ok:false`
 * answers `tabSendBillRefusalCode(reason)`. Without that RPC (migration not applied),
 * and on the single-order path, the PostgREST update must change exactly one
 * row; zero rows answers `tab_bill_not_sendable` on a tab and
 * `transition_not_allowed` on a single order. Any refusal means: do NOT call
 * the provider.
 */
export async function applyVenueOrderReprice(
  client: ServiceClient,
  input: {
    orderId: string;
    sessionId: string | null;
    reprice: Record<string, unknown>;
  },
  log: Log = console.error,
): Promise<VenueOrderRepriceResult> {
  if (input.sessionId !== null) {
    const { data, error } = await client.rpc(TAB_SEND_BILL_RPC, {
      p_session_id: input.sessionId,
      p_order_id: input.orderId,
      p_reprice: input.reprice,
    });
    if (!error) {
      const result = (data ?? {}) as Record<string, unknown>;
      if (result.ok === true) return { ok: true };
      const reason = typeof result.reason === "string" ? result.reason : null;
      log("[venue-order-staff] tab bill not sendable", { reason });
      return { ok: false, code: tabSendBillRefusalCode(reason) };
    }
    if (!isMissingRpcError(error, TAB_SEND_BILL_RPC)) {
      log("[venue-order-staff] tab send bill failed", safeErrorLog(error));
      return { ok: false, code: "order_total_invalid" };
    }
    log("[venue-order-staff] tab send bill RPC missing; PostgREST fallback");
  }

  const { data: rows, error: updateError } = await client
    .from("venue_orders")
    .update(input.reprice)
    .eq("id", input.orderId)
    .eq("payment_status", "pending")
    .select("id");
  if (updateError) {
    log("[venue-order-staff] reprice failed", safeErrorLog(updateError));
    return { ok: false, code: "order_total_invalid" };
  }
  if (!Array.isArray(rows) || rows.length !== 1) {
    log("[venue-order-staff] reprice changed no pending order", {
      orderId: input.orderId,
      rows: Array.isArray(rows) ? rows.length : null,
    });
    return {
      ok: false,
      code: input.sessionId !== null
        ? "tab_bill_not_sendable"
        : "transition_not_allowed",
    };
  }
  return { ok: true };
}
