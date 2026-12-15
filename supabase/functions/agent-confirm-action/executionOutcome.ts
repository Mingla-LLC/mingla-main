/**
 * agent-confirm-action — how an executor failure is answered.
 *
 * Kept out of index.ts so tests can execute the decisions without starting
 * the server (#2113: a check that only reads source text carries no
 * information).
 */

import { ToolError } from "../_shared/agentToolHelpers.ts";
import type { AriFailureReply } from "../_shared/ariFailureCopy.ts";
import { emitOwnerText } from "../_shared/ariOwnerEmit.ts";

/**
 * Did this executor failure possibly commit? Only a receipt-backed write whose
 * failure is transport-shaped (or untyped) is ambiguous: it stays `executing`
 * so a retry replays the operation receipt. A typed refusal — including
 * #3355's DOMAIN_REFUSED, re-typed from the RPC's raise code — is terminal.
 */
export function isAmbiguousExecutionFailure(
  receiptBacked: boolean,
  err: unknown,
): boolean {
  return receiptBacked &&
    (!(err instanceof ToolError) ||
      ["RPC_FAILED", "EDGE_FAILED", "WRITE_FAILED"].includes(err.code));
}

/**
 * The HTTP status for a `ToolError` raised by a tool executor.
 *
 * 4xx = recoverable validation errors that the user can resolve by adjusting
 * their request (rename the brand, pick a different event, choose a different
 * visibility). 5xx is reserved for genuine server-side issues.
 *
 * Hoisted out of the catch block so it is CALLABLE by a test. Per #2113 a check
 * that can only read source text carries no information; the status mapping is
 * proven by executing this function, in
 * `supabase/functions/agent-confirm-action/__tests__/issue_2009_private_visibility_status.test.ts`.
 * The mapping itself is unchanged apart from the one branch named below.
 */
export function toolErrorHttpStatus(code: string): number {
  if (
    ["OWNERSHIP_DENIED", "ROLE_DENIED", "BRAND_ACCESS_DENIED"].includes(code)
  ) return 403;
  if (["ROLE_CHECK_UNAVAILABLE", "PAYOUT_CHECK_FAILED"].includes(code)) {
    return 503;
  }
  if (code === "INVALID_ARGS" || code === "SLUG_TAKEN") return 400;
  if (
    [
      "PAYOUT_NOT_READY",
      // #4711 — Nigeria saved; the payments step failed or was refused.
      "NIGERIA_PAYMENTS_NOT_READY",
      "NIGERIA_PAYOUTS_NEED_OWNER",
      "TAX_REGISTRATION_REQUIRED",
      "EVENT_CURRENCY_REQUIRED",
    ].includes(code)
  ) return 409;
  // ORCH-1103 — delete refused because the brand has upcoming/live events.
  // Recoverable, user-actionable conflict (cancel/transfer first) → 409.
  if (code === "DELETE_BLOCKED_BY_EVENTS") return 409;
  // #1981 — paid cancel refused; organiser clears it by calling refund_order
  // instead (same Host money-screen routing). Conflict / adjust-request → 409,
  // never 500 (safe_to_retry).
  if (code === "PAID_ORDER_MUST_REFUND") return 409;
  if (code === "REFUND_PREVIEW_UNPRICED") return 409;
  if (code === "DOMAIN_ACTION_REFUSED") return 409;
  // issue #3645 — a paid publish by a member who has not accepted the Organiser
  // Terms. Refused before any write; the member clears it by accepting in the
  // app. A conflict the user resolves elsewhere, never a 500 (safe_to_retry).
  if (code === "ORGANISER_TERMS_REQUIRED") return 409;
  // issue #3355 P6 follow-up — a "tell the owner" note that can't go out (no
  // brand group chat the teammate can post in, the words went stale, or the
  // caller is the owner). Nothing was sent; never a 500.
  if (
    ["OWNER_NOTE_UNAVAILABLE", "OWNER_NOTE_CHANGED", "OWNER_NOTE_NOT_NEEDED"]
      .includes(code)
  ) return 409;
  // issue #3355 P7 — Ari's payout-country pick refused (unsupported country,
  // a currency already set, or the payout rail could not be chosen). Nothing
  // was saved; never a 500.
  if (
    [
      "PAYOUT_COUNTRY_UNSUPPORTED",
      "PAYOUT_COUNTRY_ALREADY_SET",
      "PAYOUT_COUNTRY_NOT_SAVED",
    ].includes(code)
  ) return 409;
  // issue #4389 — brand setup and delete refusals (bank country locked or
  // not allowed, one brand in setup at a time, money still owed, the payment
  // partner refused to close the account). Nothing was saved; never a 500.
  if (
    [
      "PAYOUT_COUNTRY_LOCKED",
      "FORBIDDEN",
      "BRAND_NOT_FOUND",
      "COUNTRY_AMBIGUOUS",
      "DRAFT_EXISTS",
      "EXISTING_INCOMPLETE_BRAND",
      "DELETE_BLOCKED",
      "PAYMENT_ACCOUNT_CLOSE_REFUSED",
      "CONFIRM_NAME_MISMATCH",
      "NOT_A_DRAFT",
    ].includes(code)
  ) return 409;
  // issue #3355 P1 (D-9) — a deterministic publish/money refusal from the
  // database (ariRefusalCopy.ts). Nothing was saved; the owner clears it by
  // fixing the named thing, so it is a conflict, never a 500 or a 202.
  if (code === "DOMAIN_REFUSED") return 409;
  // issue #2592 — an optimistic-concurrency conflict. The resource moved under
  // the caller, so the request is CORRECTLY refused and the caller resolves it
  // by re-reading the current version. That is the same 409 the Edge-owned
  // version-conflict siblings already return (`manage-stay-inventory`,
  // `stay-reservations`, `manage-brand-discovery-currency` all map their stable
  // conflict literal to 409). Before this branch a stale version fell through
  // to 500 — a server fault, and the one status the Ari envelope contract
  // classifies `safe_to_retry: true`, which is precisely what a deterministic
  // caller mistake must never be told.
  if (code === "VERSION_CONFLICT") return 409;
  // issue #2009 (BINDING SPEC AMENDMENT 3B, Defect 4) — `business_set_event_visibility`
  // refuses every transition entering or leaving Private while #1931's private-access
  // release stays frozen. This is a KNOWN, EXPECTED, CORRECTLY-REFUSED request, not a
  // server fault, and it previously fell through to 500.
  //
  // 400 rather than 403/409, to match this map's own semantics: the organiser resolves
  // it by adjusting the requested value — the shipped copy is literally "Choose Public
  // or Unlisted for now" — which is exactly the SLUG_TAKEN shape (a value the server
  // will not accept in its current state). 403 is reserved here for access denial, and
  // 409 for a conflict the user clears by acting on OTHER resources first
  // (cancel/transfer the brand's events), neither of which describes this.
  //
  // CASE-INSENSITIVE ON PURPOSE, and this is the whole reason the branch works.
  // Amendment 3B names the RPC's stable code `private_visibility_unavailable`, but the
  // code that actually ARRIVES here is the UPPERCASED one: agentTools.ts's
  // `issue2009VisibilityToolError` builds `new ToolError(code.toUpperCase(), copy)`.
  // A branch matching only the lowercase literal would read correctly, pass a
  // source-text check, and never once fire — the exact unfalsifiable-check bug class
  // #2113 exists to stop. One condition, one branch, either spelling.
  if (code.toUpperCase() === "PRIVATE_VISIBILITY_UNAVAILABLE") return 400;
  return 500;
}

/**
 * #3355 bundle 5 — does finalizing this executed write need its operation
 * receipt? Receipt-backed tools do, except a result that says it was written
 * without one (tell_owner_in_brand_group sent before its migration applied).
 */
export function requiresOperationReceipt(
  receiptBacked: boolean,
  result: unknown,
): boolean {
  return receiptBacked &&
    !((result as { receipt_backed?: unknown } | null)?.receipt_backed === false);
}

/**
 * #4599 P10 (I-ARI-LEDGER-MATCHES-OUTCOME): what a returned (not thrown)
 * executor result says happened. An executor states it as
 * `outcome: "applied" | "not_applied" | "partial"`; the site change-set's
 * older `status: "rolled_back" | "partly_applied"` reads the same way. Any
 * other result is applied, as before.
 */
export type ExecutionOutcome = "applied" | "not_applied" | "partial";

export function executionOutcomeOf(result: unknown): ExecutionOutcome {
  const row = result !== null && typeof result === "object" &&
      !Array.isArray(result)
    ? result as Record<string, unknown>
    : null;
  if (!row) return "applied";
  if (
    row.outcome === "applied" || row.outcome === "not_applied" ||
    row.outcome === "partial"
  ) return row.outcome;
  if (row.status === "rolled_back") return "not_applied";
  if (row.status === "partly_applied") return "partial";
  return "applied";
}

/**
 * The pending row's terminal record for an outcome that is not "applied".
 * The pending status has no "partial" value (a new status needs a
 * migration), so a partial result is recorded as failed with reason
 * PARTLY_APPLIED, and a rolled-back one as failed with reason ROLLED_BACK.
 * The reply is the server's own honest sentence for the result.
 */
export function unappliedTerminal(
  outcome: Exclude<ExecutionOutcome, "applied">,
  honestText: string | null,
): { failureReason: string; failureReply: AriFailureReply } {
  const partial = outcome === "partial";
  const fallback = partial
    ? "Part of this change was applied and part was not. Check it before you go on."
    : "That change couldn't be applied, so nothing was changed.";
  return {
    failureReason: partial ? "PARTLY_APPLIED" : "ROLLED_BACK",
    failureReply: {
      text: emitOwnerText("failure", honestText ?? fallback, {
        fallback,
        surface: "failure_reply",
      }),
      structured: {
        failure: {
          v: 1,
          class: "tool_failed",
          retryable: !partial,
          changed_anything: partial,
        },
      },
    },
  };
}
