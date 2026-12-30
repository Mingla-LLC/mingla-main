/**
 * #5022: what the Till says about a refund, and what it offers. Pure: no React,
 * no network. The server says where a refund stands (`refundStatus`); a server
 * that does not say leaves the Till exactly as it was.
 *
 * I-5022-REFUND-STATUS-IS-THE-SERVERS | issue #5022 | The Till never works out a refund's state itself, offers Give it back another way and Try the card again only when the server says this person may (`refundCanSort`) and, for the card, that it can work (`refundCanRetry`), and shows no new words to an older server. Enforced by tillRefunds.issue5022.implementor.test.ts and tillRefunds.issue5022.render.test.tsx.
 *
 * I-5022-NO-ANSWER-IS-SAID | issue #5022 | While the server says a provider has not answered yet (`refundChecking`), the Till and Orders say so and show no button that sends or gives back that money. Enforced by tillRefunds.issue5022.render.test.tsx and issue_5022_order_refund.implementor.test.tsx.
 */
import type { TillChecks, TillPayment, TillRefundChecking, TillRefundStatus, TillRefundToSort, TillSale } from "../../../services/venueTillService";
import { formatCurrency } from "../../../utils/currency";
import { REFUND_COPY } from "./refundCopy";
import { tillAttemptFor, type TillAttempt } from "./tillPayModel";

export type RefundTone = "plain" | "ok" | "bad";

export interface RefundView {
  title: string;
  body: string | null;
  tone: RefundTone;
  /** Give it back another way. */
  canSort: boolean;
  /** Try the card again: only while the card can get all that is still owed. */
  canRetry: boolean;
}

type RefundFacts = Pick<TillPayment, "refundStatus" | "refundStatusMinor" | "refundedMinor" | "refundCanSort" | "refundCanRetry" | "refundChecking">;

/** The amount a refund's status is about. */
export const refundMinorOf = (p: Pick<TillPayment, "refundStatusMinor" | "refundedMinor">): number =>
  p.refundStatusMinor ?? p.refundedMinor;

/** The refund on one payment, in words; null when there is nothing to say. */
export function refundView(p: RefundFacts, money: (minor: number) => string): RefundView | null {
  const status = p.refundStatus ?? null;
  if (status === null) return null;
  if (p.refundChecking) {
    return { title: REFUND_COPY.checking(p.refundChecking), body: null, tone: "plain", canSort: false, canRetry: false };
  }
  const amount = money(refundMinorOf(p));
  switch (status) {
    case "sent":
      return { title: REFUND_COPY.sent(amount), body: REFUND_COPY.sentBody, tone: "plain", canSort: false, canRetry: false };
    case "refunded":
    case "returned":
      return { title: REFUND_COPY.done(amount), body: null, tone: "ok", canSort: false, canRetry: false };
    case "failed":
      return { title: REFUND_COPY.failed, body: REFUND_COPY.failedBody(amount), tone: "bad", canSort: p.refundCanSort === true,
        canRetry: p.refundCanSort === true && p.refundCanRetry === true };
    default: {
      const never: never = status;
      return never;
    }
  }
}

/** The line under a check in Checks. */
export function checkRefundNote(
  status: TillRefundStatus | null | undefined,
  checking?: TillRefundChecking | null,
): { text: string; tone: RefundTone } | null {
  if (checking) return { text: REFUND_COPY.checking(checking), tone: "plain" };
  switch (status) {
    case "failed":
      return { text: REFUND_COPY.failed, tone: "bad" };
    case "sent":
      return { text: REFUND_COPY.sentShort, tone: "plain" };
    case "refunded":
    case "returned":
      return { text: REFUND_COPY.doneShort, tone: "plain" };
    default:
      return null;
  }
}

/**
 * The ordinary Refund button. A refund that didn't go through is sorted first,
 * one on its way for the whole payment leaves nothing to refund, and one the
 * provider has not answered about is waited for.
 */
export function refundButtonShown(
  p: Pick<TillPayment, "state" | "amountMinor" | "tipMinor" | "refundStatus" | "refundStatusMinor" | "refundedMinor" | "refundChecking">,
  canManageMoney: boolean,
): boolean {
  if (!canManageMoney || p.state === "refunded" || p.refundStatus === "failed" || p.refundChecking) return false;
  return !(p.refundStatus === "sent" && refundMinorOf(p) >= p.amountMinor + p.tipMinor);
}

/**
 * What to say once a refund was answered. Card money is on its way, not there
 * yet; cash and the venue's own machine have already given it back. The
 * payments the refund touched are the ones the answer changed.
 */
export function refundAnswerWords(
  before: Pick<TillSale, "payments"> | null | undefined,
  after: Pick<TillSale, "payments"> | null | undefined,
): { kind: "success" | "error"; message: string } {
  const touched = (after?.payments ?? []).filter((p) => {
    const was = before?.payments.find((b) => b.id === p.id);
    return was === undefined || was.refundedMinor !== p.refundedMinor || was.refundStatus !== p.refundStatus ||
      was.refundStatusMinor !== p.refundStatusMinor;
  }).filter((p) => (p.refundStatus ?? null) !== null);
  if (touched.some((p) => p.refundStatus === "failed")) return { kind: "error", message: REFUND_COPY.failed };
  if (touched.some((p) => p.method === "tap" || p.method === "scan")) return { kind: "success", message: REFUND_COPY.sentToast };
  return { kind: "success", message: REFUND_COPY.doneShort };
}

/** Paid today, less the checks already listed on top because their refund needs sorting. */
export function paidWithoutToSort<T extends { id: string }>(paid: readonly T[], toSort: readonly TillRefundToSort[]): T[] {
  return paid.filter((c) => !toSort.some((r) => r.saleId === c.id));
}

/** An amount on a check in Checks, in that check's own currency; never in a guessed one. */
export const checkMoney = (minor: number, currency: string): string =>
  currency === "" ? "--" : formatCurrency(minor, currency, true);

/** One try at sorting a refund, and when that refund had last failed as it was made. */
export interface SortAttempt extends TillAttempt {
  readonly failedAt: string | null;
}

/** When a payment's refund last failed, as the server says it; null when it is not (or not known to be) failed. */
export const lastFailedAt = (checks: Pick<TillChecks, "refundsToSort"> | null, paymentId: string): string | null =>
  (checks?.refundsToSort ?? []).reduce<string | null>((last, r) =>
    r.paymentId === paymentId && r.failedAt !== null && (last === null || r.failedAt > last) ? r.failedAt : last, null);

/**
 * The request id for one tap. A try whose answer was lost keeps its id, so the
 * server answers that try. Once the refund has failed again since, that try is
 * over: the tap is a new one, with a new id.
 */
export const sortAttemptFor = (
  kept: SortAttempt | undefined,
  key: string,
  failedAt: string | null,
  makeId?: () => string,
): SortAttempt => {
  const failedSince = kept !== undefined && kept.failedAt !== null && failedAt !== null && failedAt > kept.failedAt;
  return kept !== undefined && !failedSince ? kept : { ...tillAttemptFor(null, key, makeId), failedAt };
};
