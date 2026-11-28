/**
 * Issue #3645 (18 Nov payments audit, item 5): when the source-refund runner
 * stops retrying a Paystack refund and hands it to support review.
 *
 * Before this, the sweep rescheduled EVERY runner error with no cap (the
 * backoff counts attempt rows, so it settled at about one try per 5-minute
 * cron tick, forever), and the buyer kept reading "delayed, we're retrying".
 * Pure: no client, no fetch. The runner reads the retry history and records
 * the outcome; `sourceRefundControlPlane.ts` owns both.
 */
import { PaystackApiError } from "./paystack.ts";
import { paystackRefundNotSent } from "./paystackRefunds.ts";

/**
 * A refund below Paystack's minimum: the adapter refuses it before sending,
 * every time. The source-refund runner always names the amount, so this holds
 * for a full refund of a small charge too (a sub-NGN 50 charge predates the
 * provider minimum on charges).
 */
export const PAYSTACK_REFUND_BELOW_MINIMUM_CODE = "paystack_refund_below_minimum";

/** Paystack answered the refund POST with a refusal (400, 404 or 422). */
export const PAYSTACK_REFUND_REFUSED_CODE = "paystack_refund_refused";

/**
 * The codes that count toward the cap, together: a refusal and the two 409
 * ambiguities can alternate on one refund (a low balance, then a lagging
 * refund list), and they share one budget.
 */
export const PAYSTACK_REFUND_CAPPED_CODES = [
  PAYSTACK_REFUND_REFUSED_CODE,
  "paystack_refund_transaction_state_ambiguous",
  "paystack_refund_duplicate_ambiguous",
] as const;

export type PaystackRefundCappedCode = typeof PAYSTACK_REFUND_CAPPED_CODES[number];

/** At least this many earlier retries with a capped code in this attempt... */
export const PAYSTACK_REFUND_STOP_MIN_RETRIES = 10;

/** ...and the first of them at least this long ago. */
export const PAYSTACK_REFUND_STOP_AFTER_MS = 24 * 60 * 60 * 1000;

const REFUSED_STATUSES = new Set([400, 404, 422]);

export type PaystackSourceRefundFailure =
  | { kind: "below_minimum"; code: typeof PAYSTACK_REFUND_BELOW_MINIMUM_CODE }
  | { kind: "capped"; code: PaystackRefundCappedCode }
  | { kind: "other" };

/**
 * What one failed `createPaystackRefund` call means for the runner.
 * Anything not named here (a 401/403 key problem, 408/429/5xx, a network
 * error, a failed verify or refund-list read, an identity mismatch) is
 * "other" and keeps today's retry unchanged.
 */
export function classifyPaystackSourceRefundError(
  error: unknown,
): PaystackSourceRefundFailure {
  if (!(error instanceof PaystackApiError)) return { kind: "other" };
  const notSent = paystackRefundNotSent(error);
  if (
    notSent && error.status === 422 &&
    error.message.startsWith("Paystack partial refunds must be")
  ) {
    return { kind: "below_minimum", code: PAYSTACK_REFUND_BELOW_MINIMUM_CODE };
  }
  // Both ambiguities are 409: state_ambiguous is raised before sending (not
  // sent) and again after a duplicate-signal POST (sent); both are capped.
  if (
    error.status === 409 &&
    (error.message === "paystack_refund_transaction_state_ambiguous" ||
      error.message === "paystack_refund_duplicate_ambiguous")
  ) {
    return { kind: "capped", code: error.message };
  }
  if (
    !notSent && error.message === "Paystack refund failed" &&
    REFUSED_STATUSES.has(error.status)
  ) {
    return { kind: "capped", code: PAYSTACK_REFUND_REFUSED_CODE };
  }
  return { kind: "other" };
}

/**
 * Stop only after BOTH enough retries and a long enough time: a low balance or
 * a refund list that lags behind a reversal (#1430) can take hours to clear,
 * and every stop tells the buyer and the brand "needs support review".
 * `firstRetryAt` is the earliest capped retry since this attempt began (an
 * Admin retry_terminal starts a new attempt, so the budget starts over).
 */
export function paystackSourceRefundShouldStop(params: {
  priorRetries: number;
  firstRetryAt: string | null;
  now: Date;
}): boolean {
  if (params.priorRetries < PAYSTACK_REFUND_STOP_MIN_RETRIES) return false;
  if (params.firstRetryAt === null) return false;
  const first = Date.parse(params.firstRetryAt);
  if (!Number.isFinite(first)) return false;
  return params.now.getTime() - first >= PAYSTACK_REFUND_STOP_AFTER_MS;
}

/**
 * The safe reason code the sweep (and the venue staff-cancel hand-off) passes
 * to `schedule_source_refund_retry`: the error's code prefix when it is a safe
 * token, otherwise `runner_failed`.
 */
export function sourceRefundRetryReasonCode(caught: unknown): string {
  const code = caught instanceof Error
    ? caught.message.split(":")[0]
    : "runner_failed";
  return /^[a-z0-9_]{3,80}$/.test(code) ? code : "runner_failed";
}
