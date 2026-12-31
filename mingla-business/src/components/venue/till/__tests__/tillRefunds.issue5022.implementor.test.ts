/**
 * Issue #5022: refunds that didn't go through, as data: what the server's
 * answer becomes, what is sent, and where the alert opens. The screens are in
 * tillRefunds.issue5022.render.test.tsx.
 *
 * FAILS ON REVERT: each test names the rule it holds.
 */
import { execFileSync } from "node:child_process";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockInvoke = jest.fn<(fn: string, options: { body: Record<string, unknown> }) => Promise<unknown>>();
jest.mock("../../../../services/supabase", () => ({
  supabase: { functions: { invoke: (fn: string, options: { body: Record<string, unknown> }) => mockInvoke(fn, options) } },
}));
jest.mock("@react-native-async-storage/async-storage", () => ({ __esModule: true, default: { setItem: jest.fn(), getItem: jest.fn(), removeItem: jest.fn() } }));

import { answerStepUp, clearAllTillStaffSessions, setTillStaffSession } from "../../../../services/tillStaffSession";
import { fetchTillChecks, giveBackTillRefund, mapTillSale, retryTillRefund } from "../../../../services/venueTillService";
import { parseBusinessDeepLink } from "../../../../services/businessNotificationRouting";
import { resolvePushOpen } from "../../../../services/pushTargets";
import { tillErrorCopy } from "../tillErrorCopy";
import { latePayments } from "../tillPayModel";
import { refundAnswerWords, refundButtonShown, refundView } from "../tillRefundModel";

const VENUE = "00000000-5022-4000-8000-0000000000a1";
const SALE = "11111111-5022-4111-8111-111111111111";
const ORDER = "33333333-5022-4333-8333-333333333333";
const BRAND = "22222222-5022-4222-8222-222222222222";
const success = (data: unknown) => ({ data: { kind: "success", data }, error: null });
/** The same words with ordinary spaces (two of them hold together on screen). */
const plain = (words: string): string => words.replace(/\u00a0/g, " ");
const money = (minor: number): string => `$${(minor / 100).toFixed(2)}`;
const pay = { id: "p", method: "scan", state: "refunded", amountMinor: 900, tipMinor: 0, refundedMinor: 900 };
const one = (over: Record<string, unknown>) => mapTillSale({ id: SALE, payments: [{ ...pay, ...over }] }).payments[0];

beforeEach(() => {
  mockInvoke.mockReset();
  clearAllTillStaffSessions();
});

describe("rule 3: the fields are only there when the server sends them", () => {
  test("a payment and Checks from an older server", async () => {
    const old = one({});
    expect("refundStatus" in old || "refundStatusMinor" in old || "refundCanSort" in old).toBe(false);
    expect(refundView(old, money)).toBeNull();
    mockInvoke.mockResolvedValueOnce(success({ open: [], paid: [{ id: SALE }] }));
    const checks = await fetchTillChecks(VENUE);
    expect("refundStatus" in checks.paid[0]).toBe(false);
    expect(checks.refundsToSort).toEqual([]);
  });
  test("a status this app does not know says nothing rather than something wrong", () => {
    expect(refundView(one({ refundStatus: "something_new", refundStatusMinor: 900 }), money)).toBeNull();
  });
});

describe("rule 1: what is offered", () => {
  test("the amount is the refund's own, not the payment's", () => {
    expect(refundView(one({ refundStatus: "failed", refundStatusMinor: 450, refundCanSort: true }), money))
      .toMatchObject({ body: "The guest still needs their $4.50 back.", canSort: true });
  });
  test("the card is offered only when the server says it can get the money", () => {
    const says = (over: Record<string, unknown>) => refundView(one({ refundStatus: "failed", refundStatusMinor: 450, ...over }), money)?.canRetry;
    expect([says({ refundCanSort: true, refundCanRetry: true }), says({ refundCanSort: true, refundCanRetry: false }), says({ refundCanSort: true }),
      says({ refundCanSort: false, refundCanRetry: true })]).toEqual([true, false, false, false]);
  });
  test("Refund is not offered while a failed one waits, or once all of it is on its way", () => {
    expect(refundButtonShown(one({ state: "paid", refundedMinor: 0 }), true)).toBe(true);
    expect(refundButtonShown(one({ state: "paid", refundedMinor: 0 }), false)).toBe(false);
    expect(refundButtonShown(one({ state: "paid", refundedMinor: 0, refundStatus: "failed", refundStatusMinor: 900 }), true)).toBe(false);
    expect(refundButtonShown(one({ state: "paid", refundStatus: "sent", refundStatusMinor: 900 }), true)).toBe(false);
    expect(refundButtonShown(one({ state: "partially_refunded", refundedMinor: 400, refundStatus: "sent", refundStatusMinor: 400 }), true)).toBe(true);
  });
  test("a late payment whose refund didn't go through is sorted as a refund, not asked about twice", () => {
    const late = (over: Record<string, unknown>) => mapTillSale({ id: SALE, payments: [{ ...pay, state: "paid", lateAt: "2026-12-27T20:00:00Z", refundedMinor: 0, ...over }] });
    expect(latePayments(late({ refundStatus: "failed", refundStatusMinor: 900 }))).toHaveLength(0);
  });
  test("while the provider has not answered there is nothing to press, whatever else the server says", () => {
    for (const refundStatus of ["sent", "failed"]) {
      const p = one({ refundStatus, refundStatusMinor: 450, refundedMinor: 450, state: "partially_refunded", refundCanSort: true, refundCanRetry: true,
        refundChecking: "stripe", paidLate: true });
      expect(refundView(p, money)).toMatchObject({ body: null, tone: "plain", canSort: false, canRetry: false });
      expect(refundButtonShown(p, true)).toBe(false);
      expect(latePayments({ state: "paid", payments: [p] } as never)).toEqual([]);
    }
    // Any other word is not an answer this app knows.
    expect("refundChecking" in one({ refundStatus: "sent", refundChecking: "somebody" })).toBe(false);
  });
  test("refusals in words", () => {
    expect(plain(tillErrorCopy("till_refund_already_sorted"))).toBe("Someone already sorted this refund.");
    expect(tillErrorCopy("till_refund_not_failed")).toBe("This card refund can still go through, so nothing changed.");
    expect(plain(tillErrorCopy("till_refund_amount_changed"))).toBe("The amount to give back has changed. We've refreshed it.");
    expect(plain(tillErrorCopy("till_refund_card_closed"))).toBe("This can't go back on the card. Give it back another way.");
    expect(plain(tillErrorCopy("till_refund_too_small_for_card"))).toBe("This is too small to go back on the card. Give it back another way.");
  });
});

test("rule 2: an item refund spread over cash and card says the card part is on its way", () => {
  const before = { payments: [one({ id: "c", method: "cash", state: "paid", refundedMinor: 0, refundStatus: null }), one({ id: "s", state: "paid", refundedMinor: 0, refundStatus: null })] };
  const after = { payments: [one({ id: "c", method: "cash", refundStatus: "refunded" }), one({ id: "s", refundStatus: "sent" })] };
  expect(plain(refundAnswerWords(before, after).message)).toBe("Refund sent. It can take a few days to reach the guest.");
  expect(refundAnswerWords(before, { payments: [after.payments[0], before.payments[1]] }).message).toBe("Refunded");
});

describe("what is sent", () => {
  test.each<[string, () => Promise<{ id: string }>, Record<string, unknown>]>([
    ["refund_retry", () => retryTillRefund({ venueId: VENUE, paymentId: "p", amountMinor: 700, clientRequestId: "r1" }), { amountMinor: 700 }],
    ["refund_give_back", () => giveBackTillRefund({ venueId: VENUE, paymentId: "p", amountMinor: 700, method: "cash", clientRequestId: "r1" }), { amountMinor: 700, method: "cash" }],
  ])("%s carries the request id, and on a Till device asks for a refund PIN with the same id", async (action, call, extra) => {
    setTillStaffSession({ venueId: VENUE, token: "ab".repeat(32), memberId: "m1", memberUserId: "u1", name: "Ada", canApprove: true, autoLockMinutes: 2 });
    mockInvoke
      .mockResolvedValueOnce({ data: null, error: { message: "x", context: { json: async () => ({ code: "pin_step_up_required" }) } } })
      .mockResolvedValueOnce(success({ sale: { id: SALE } }));
    const result = call();
    await new Promise((resolve) => setTimeout(resolve, 0));
    answerStepUp({ pin: "2580", memberId: null });
    expect((await result).id).toBe(SALE);
    const bodies = mockInvoke.mock.calls.map((c) => c[1].body);
    expect(bodies[0]).toMatchObject({ action, venueId: VENUE, paymentId: "p", clientRequestId: "r1", ...extra });
    expect(bodies[1]).toMatchObject({ action, clientRequestId: "r1", stepUp: { pin: "2580" } });
  });
});

describe("rule 1: the alert opens its check", () => {
  const open = (data: Record<string, unknown>) => resolvePushOpen({ type: "business.refund_stuck", brandId: BRAND, ...data });
  const CHECK = `/venue/${VENUE}/till?checks=1&check=${SALE}`;
  test("from its ids, and from its link alone", () => {
    expect(JSON.stringify(open({ venueId: VENUE, saleId: SALE, deepLink: `mingla-business://venue/${VENUE}/till/${SALE}` }))).toContain(CHECK);
    expect(JSON.stringify(open({ deepLink: `mingla-business://venue/${VENUE}/till/${SALE}` }))).toContain(CHECK);
  });
  test("one of a phone order opens that order, from the very link the server writes", () => {
    // The server this update talks to is the one #5078 put live, not this branch's older copy.
    const live = (path: string): string =>
      execFileSync("git", ["show", `07936b4ebd:supabase/${path}`], { cwd: __dirname, encoding: "utf8", maxBuffer: 1 << 26 });
    const sql = live("migrations/20290413006000_issue_5022_order_refund_failed.sql");
    const written = /'(mingla-business:[^']+)' \|\| v\.venue_id \|\| '([^']+)' \|\| v\.id,/.exec(sql);
    const link = `${written?.[1]}${VENUE}${written?.[2]}${ORDER}`;
    expect(link).toBe(`mingla-business://venue/${VENUE}/orders/${ORDER}`);
    // The push sender writes the same link from the ids.
    expect(live("functions/_shared/push/kinds/hostMoments.ts"))
      .toContain("`mingla-business://venue/${venue}/orders/${order}`");
    const target = `/venue/${VENUE}?module=orders&item=${ORDER}`;
    expect(open({ venueId: VENUE, orderId: ORDER, deepLink: link }).target).toBe(target);
    expect(open({ deepLink: link }).target).toBe(target);
    // Any other alert with that link opens it too; one that names no order opens the list.
    expect(parseBusinessDeepLink(link)).toBe(target);
    expect(parseBusinessDeepLink(`mingla-business://venue/${VENUE}/orders`)).toBe(`/venue/${VENUE}?module=orders`);
  });
  test("a stuck refund that is not a Till one still opens the brand's payments", () => {
    const answer = JSON.stringify(open({ deepLink: `mingla-business://brand/${BRAND}/payments` }));
    expect(answer).toContain(`/brand/${BRAND}/payments`);
    expect(answer).not.toContain("/till");
  });
});
