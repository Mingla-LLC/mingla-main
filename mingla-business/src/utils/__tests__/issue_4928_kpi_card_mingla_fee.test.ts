/**
 * #4928 Decision 5 — the event money card names Mingla's fee actually taken.
 * Regression: orders whose pricing_breakdown.absorbed is 12% (VAT 7.5% +
 * Mingla 1.5% + service 3%) but whose recorded application fee is 4.5% must
 * show 4.5% (NGN 15,300 on NGN 340,000), never the 12% (NGN 40,800).
 *
 * FAILS ON REVERT: the old absorbed sum reads 4,080,000 minor units.
 */
import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

import { minglaFeeTakenCents } from "../minglaFeeTaken";

type FeeOrder = Parameters<typeof minglaFeeTakenCents>[0][number] & {
  absorbedCostsCents: { taxCents: number; miglaFeeCents: number; serviceFeeCents: number };
};

const order = (id: string, totalCents: number, status: FeeOrder["status"] = "paid"): FeeOrder => ({
  eventId: "e-1",
  status,
  stripeApplicationFeeAmountCents: Math.round(totalCents * 0.045),
  absorbedCostsCents: {
    taxCents: Math.round(totalCents * 0.075),
    miglaFeeCents: Math.round(totalCents * 0.015),
    serviceFeeCents: Math.round(totalCents * 0.03),
  },
});

describe("#4928 event money card fee line", () => {
  test("12% absorbed, 4.5% fee: shows the 4.5%", () => {
    const orders = [order("a", 6_000_000), order("b", 11_000_000), order("c", 11_000_000), order("d", 6_000_000)];
    const absorbed = orders.reduce((sum, o) => sum + o.absorbedCostsCents.taxCents +
      o.absorbedCostsCents.miglaFeeCents + o.absorbedCostsCents.serviceFeeCents, 0);
    expect(absorbed).toBe(4_080_000);
    expect(minglaFeeTakenCents(orders, "e-1")).toBe(1_530_000);
  });

  test("other events, unpaid and fee-less orders add nothing", () => {
    expect(minglaFeeTakenCents([
      { ...order("x", 1_000_000), eventId: "e-2" },
      order("y", 1_000_000, "refunded_full" as FeeOrder["status"]),
      { ...order("z", 1_000_000), stripeApplicationFeeAmountCents: null as unknown as number },
    ], "e-1")).toBe(0);
  });

  test("the card copy names Mingla's fee, not VAT", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../components/event/EventDetailKpiCard.tsx"), "utf8");
    expect(src).toContain("Mingla’s 4.5% fee: ");
    expect(src).not.toContain("in VAT &");
  });
});
