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
 * The RPCs live in migrations the edge can reach before they are applied (the
 * edge deploys on merge, migrations are applied by hand later), so each has a
 * fallback here: the attempt-scoped reopen (#4490, 20281210004490) falls back
 * to the session reopen of #3645 (20281209003645), and a missing send-bill RPC
 * falls back to the PostgREST reprice, checked to have changed exactly one
 * row. Deps are injected so this is testable without serving the function.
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

/** What one bill_to_phone close attempt knows about its own bill. */
export interface TabBillAttempt {
  /**
   * This attempt's own id. The settlement order it INSERTS carries it as
   * `metadata.close_attempt_id`; an order it only replayed by its key carries
   * another attempt's id, so this attempt's refusal never reopens that one.
   */
  attemptId: string;
  /** Set once the attempt has inserted or found its settlement order. */
  settlementOrderId: string | null;
  /** The totals biz_venue_tab_close gave this attempt (set before any refusal). */
  subtotalCents: number | null;
  tipCents: number | null;
}

/** The three sums biz_venue_tab_close returns for a bill_to_phone close. */
export interface TabCloseTotals {
  subtotal: number;
  serviceCharge: number;
  tip: number;
}

/**
 * Read the close's outstanding sums and record this attempt's totals (subtotal
 * and tip: what the reopen compares with the tab's rounds; the service charge
 * is not compared). Call it first, before any refusal the close can answer.
 */
export function beginTabBillAttempt(
  attempt: TabBillAttempt,
  closeResult: Record<string, unknown>,
): TabCloseTotals {
  const totals: TabCloseTotals = {
    subtotal: Number(closeResult.outstandingSubtotalCents ?? 0),
    serviceCharge: Number(closeResult.outstandingServiceChargeCents ?? 0),
    tip: Number(closeResult.outstandingTipCents ?? 0),
  };
  attempt.subtotalCents = totals.subtotal;
  attempt.tipCents = totals.tip;
  return totals;
}

/**
 * Reopen a `settling` bill_to_phone tab that has no bill out, for ONE close
 * attempt. The RPC (`20281210004490`) reopens only while the attempt still
 * owns the tab: its settlement order is still the tab's live one (none: the
 * tab has none), that order was inserted by this attempt (or nobody has
 * touched it for 10 minutes), and the tab's pending rounds still sum to its
 * totals. Anything else answers `superseded`, so a stale or duplicate close's
 * refusal never cancels another close's bill. It is safe after any refusal,
 * so it is always called.
 *
 * Until that migration is applied the scoped function does not exist
 * (PGRST202) and the session reopen of `20281209003645` is called instead,
 * the #4654 behaviour, except after a refusal that means the tab moved on
 * (`movedOn`): the session reopen would cancel the bill a newer close is
 * sending, so that one is skipped. Never throws: the caller is already
 * answering with a refusal and that answer must reach the pad.
 */
export async function reopenUnsentTabBill(
  client: ServiceClient,
  sessionId: string,
  attempt: TabBillAttempt,
  log: Log = console.error,
  movedOn = false,
): Promise<void> {
  try {
    let { data, error } = await client.rpc(REOPEN_UNSENT_TAB_BILL_RPC, {
      p_session_id: sessionId,
      p_order_id: attempt.settlementOrderId,
      p_attempt_id: attempt.attemptId,
      p_subtotal_cents: attempt.subtotalCents,
      p_tip_cents: attempt.tipCents,
    });
    let fellBack = false;
    if (error && isMissingRpcError(error, REOPEN_UNSENT_TAB_BILL_RPC)) {
      if (movedOn) {
        log(
          "[venue-order-staff] scoped tab reopen not applied yet; the tab moved on, left as is",
          safeErrorLog(error),
        );
        return;
      }
      log(
        "[venue-order-staff] scoped tab reopen not applied yet; session reopen",
        safeErrorLog(error),
      );
      fellBack = true;
      ({ data, error } = await client.rpc(REOPEN_UNSENT_TAB_BILL_RPC, {
        p_session_id: sessionId,
      }));
    }
    if (error) {
      log(
        !fellBack && isMissingRpcError(error, REOPEN_UNSENT_TAB_BILL_RPC)
          ? "[venue-order-staff] tab reopen skipped: migration not applied"
          : fellBack
          ? "[venue-order-staff] session tab reopen failed"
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
 * Refusals from `issue_3645_tab_send_bill` that usually mean the tab is no
 * longer this attempt's: another close reopened it or re-closed it with other
 * totals (`tab_bill_not_sendable`: tab_not_settling, totals_changed,
 * order_busy, order_not_sendable, and any unknown or malformed answer), or
 * the tab's bill already went out and failed (`tab_bill_failed`). The scoped
 * reopen decides ownership itself, so it still runs after these; only the
 * session reopen fallback (scoped migration not applied) skips them, since it
 * would cancel the bill a newer close is sending.
 */
export const TAB_BILL_SUPERSEDED_CODES: ReadonlySet<string> = new Set([
  "tab_bill_not_sendable",
  "tab_bill_failed",
  // #4490: this tab's bill is already on the guest's phone.
  "bill_already_sent",
]);

async function isSupersededRefusal(response: Response): Promise<boolean> {
  try {
    const body = await response.clone().json() as Record<string, unknown> | null;
    return typeof body?.error === "string" &&
      TAB_BILL_SUPERSEDED_CODES.has(body.error);
  } catch {
    return false;
  }
}

/**
 * Run everything after a successful bill_to_phone `biz_venue_tab_close`. A
 * response of 400 or above, or a throw, reopens the tab for THIS attempt
 * (`attempt`: `run` sets its totals and settlement order) and answers with the
 * ORIGINAL refusal (a throw answers 500 `internal_error`). A 2xx never reopens:
 * the bill is out. A refusal in `TAB_BILL_SUPERSEDED_CODES` skips only the
 * session reopen fallback.
 */
export async function withUnsentTabBillReopen(
  client: ServiceClient,
  sessionId: string,
  run: (attempt: TabBillAttempt) => Promise<Response>,
  log: Log = console.error,
): Promise<Response> {
  const attempt: TabBillAttempt = {
    attemptId: crypto.randomUUID(),
    settlementOrderId: null,
    subtotalCents: null,
    tipCents: null,
  };
  let response: Response;
  try {
    response = await run(attempt);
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
    await reopenUnsentTabBill(
      client,
      sessionId,
      attempt,
      log,
      await isSupersededRefusal(response),
    );
  }
  return response;
}

export type VenueOrderRepriceRefusal =
  | "tab_bill_not_sendable"
  | "tab_bill_failed"
  | "transition_not_allowed"
  | "order_total_invalid";

/**
 * `resume: true` (#4490): the order was already on the Mingla rail and pending,
 * so nothing was written and the caller hands back the bill it already has
 * (`resumeVenueBill`) instead of calling the provider again.
 */
export type VenueOrderRepriceResult =
  | { ok: true; resume: boolean }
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
 * and on the single-order path, the PostgREST update moves only a pending
 * `venue_collected` order and must change exactly one row; zero rows on an
 * order already pending on the Mingla rail answers `resume: true`, otherwise
 * `tab_bill_not_sendable` on a tab and `transition_not_allowed` on a single
 * order. Any refusal means: do NOT call the provider. `resume: true` means: do
 * not call it again either; hand back the bill the order has (#4490).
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
      if (result.ok === true) return { ok: true, resume: result.resume === true };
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

  // #4490: only a venue_collected order is moved onto the rail. One already
  // there is resumed, never re-priced (that rewrote the buyer and status-token
  // columns before a second provider call).
  const { data: rows, error: updateError } = await client
    .from("venue_orders")
    .update(input.reprice)
    .eq("id", input.orderId)
    .eq("payment_status", "pending")
    .eq("money_path", "venue_collected")
    .select("id");
  if (updateError) {
    log("[venue-order-staff] reprice failed", safeErrorLog(updateError));
    return { ok: false, code: "order_total_invalid" };
  }
  if (Array.isArray(rows) && rows.length === 0) {
    const { data: current, error: readError } = await client
      .from("venue_orders")
      .select("money_path, payment_status")
      .eq("id", input.orderId)
      .maybeSingle();
    if (
      !readError && current !== null && typeof current === "object" &&
      (current as Record<string, unknown>).money_path === "mingla" &&
      (current as Record<string, unknown>).payment_status === "pending"
    ) {
      return { ok: true, resume: true };
    }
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
  return { ok: true, resume: false };
}
