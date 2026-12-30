/**
 * #5022 — the guest's receipt page says when a card refund did not go through,
 * and a check that is over never asks for more money.
 */
import { tillReceiptView } from "../tillReceiptModel";

const RECEIPT = {
  receiptNo: 1, venueName: "Harmattan Kitchen", currency: "USD", paidAt: "2026-12-28T20:00:00Z", timezone: "UTC",
  lines: [{ label: "Jollof", quantity: 1, amountMinor: 900, modifiers: [] }], subtotalMinor: 900, totalMinor: 1200, paidBeforeMinor: 0,
  payment: { method: "card", amountMinor: 900, tipMinor: 0, reference: "A" }, refundedMinor: 0,
};
const keys = (raw: unknown) => tillReceiptView(raw)?.payment.map((p) => p.key);

describe("#5022 the guest's receipt page", () => {
  it("names the refund that did not go through, in the money the guest paid with", () => {
    expect(tillReceiptView({ ...RECEIPT, refundFailedMinor: 900 })?.refundFailed).toBe(
      "Your $9.00 refund didn’t go through. Ask Harmattan Kitchen to give it back another way.",
    );
    expect(tillReceiptView(RECEIPT)?.refundFailed).toBeNull();
  });
  it("is sent until the bank has paid it back, and only then refunded", () => {
    const refunds = (refundedMinor: number, refundSentMinor?: number) =>
      tillReceiptView({ ...RECEIPT, refundedMinor, refundSentMinor })?.refunds;
    expect(refunds(0)).toEqual([]);
    expect(refunds(900, 900)).toEqual(["Refund sent, $9.00"]);
    expect(refunds(900, 0)).toEqual(["Refunded, $9.00"]);
    expect(refunds(900, 600)).toEqual(["Refunded, $3.00", "Refund sent, $6.00"]);
  });
  it("a finished check has nothing left to pay", () => {
    expect(keys(RECEIPT)).toContain("left");
    expect(keys({ ...RECEIPT, finished: true })).not.toContain("left");
  });
});
