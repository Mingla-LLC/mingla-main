/**
 * #5022: a guest's venue booking (`/visit/<groupId>`) shows the server's money
 * lines once, in place of the booking's own rows. FAILS ON REVERT: drop the
 * lines, show both, or show lines whose total is no longer what is due.
 */
import React from "react";
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { Text } from "react-native";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import { createThemePalette, resolveTheme } from "@mingla/offering-rendering";
import { parseHireBooking } from "@mingla/brand-rendering/venueOffers/hireModel";
import { parsePackageBooking } from "@mingla/brand-rendering/venueOffers/packageModel";

jest.mock("../../../services/supabase", () => ({ supabase: { rpc: jest.fn() } }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));

import { HireFacts } from "../../venue/offers/VisitHireParts";
import { VisitMoney } from "../../venue/offers/VisitMoney";
import { VisitPackageFacts } from "../../venue/offers/VisitPackageParts";

interface Node { children: Array<Node | string> }
interface Tree { root: Node; unmount: () => void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => Tree;
};
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
let tree: Tree | null = null;
const show = async (node: React.ReactElement): Promise<string> => {
  await TestRenderer.act(() => { tree = TestRenderer.create(node); });
  for (let i = 0; i < 4; i += 1) {
    await TestRenderer.act(() => new Promise<void>((done) => setTimeout(done, 0)));
  }
  return textOf(tree!.root).replace(/\s+/g, " ");
};
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
});

const palette = createThemePalette(resolveTheme(null, null));
const lines = (total: number, patch: Partial<OrderMoneyLines> = {}): OrderMoneyLines => ({
  version: 1, kind: "stay", id: "g", currency: "NGN", status: "confirmed", listMinor: total,
  items: [{ name: "Garden lunch", quantity: 10, listMinor: total, reductionMinor: 0, amountMinor: total, addOn: false, free: false }],
  reductions: [], reductionMinor: 0, itemsMinor: total, serviceMinor: 0, feesAndTaxMinor: 0, tipMinor: 0,
  totalMinor: total, paidMinor: total, dueMinor: 0, refundedMinor: 0, nextPayment: null, ...patch,
} as OrderMoneyLines);
const older = <Text>older rows</Text>;

describe("#5022 visit money", () => {
  test("the server's lines replace the older rows", async () => {
    const text = await show(
      <VisitMoney money={lines(15_000_000)} bookingTotalMinor={15_000_000} palette={palette} vatLine="Includes VAT 7.5%: ₦10.00">{older}</VisitMoney>,
    );
    expect(text).toContain("Garden lunch");
    expect(text).toContain("₦150,000.00");
    expect(text).toContain("Includes VAT 7.5%: ₦10.00");
    expect(text).not.toContain("older rows");
  });

  test("no lines, or a price the venue has since changed, keeps the older rows only", async () => {
    expect(await show(<VisitMoney money={null} bookingTotalMinor={5} palette={palette}>{older}</VisitMoney>)).toBe("older rows");
    await TestRenderer.act(() => tree?.unmount());
    expect(await show(<VisitMoney money={lines(10)} bookingTotalMinor={12} palette={palette}>{older}</VisitMoney>)).toBe("older rows");
  });

  test("a part-paid package shows what is left to pay once", async () => {
    const pkg = parsePackageBooking({
      offerKind: "group_package", totalMinor: 15_000_000, totalDueMinor: 15_000_000, balanceDueMinor: 10_000_000, paidOnlineMinor: 5_000_000,
      lines: [{ name: "Garden lunch", guests: 10, unitPriceMinor: 1_500_000 }],
    });
    const booking = { currencyCode: "NGN", vatMode: "none", offer: { name: "Garden lunch" } } as never;
    const money = lines(15_000_000, { paidMinor: 5_000_000, dueMinor: 10_000_000 });
    const text = await show(<VisitPackageFacts booking={booking} pkg={pkg} palette={palette} exponent={2} moneyLines={money} />);
    expect(text.match(/₦100,000/g)).toHaveLength(1);
    expect(text).toContain("Still to pay");
    expect(text.match(/Garden lunch/g)).toHaveLength(1);
  });

  test("a hire with extras keeps every part of its price; a plain hire uses the lines", async () => {
    const hire = (extras: object[]) => parseHireBooking({
      totalMinor: 40_000_000, totalDueMinor: 40_000_000, paidMinor: 40_000_000, extras, hire: { placeName: "Courtyard", guests: 60, hireMinor: 39_000_000 },
    })!;
    const facts = (extras: object[]) => (
      <HireFacts hire={hire(extras)} palette={palette} currencyCode="NGN" exponent={2} totalDueMinor={40_000_000} paidMinor={40_000_000}
        balanceDueMinor={0} showMoney moneyLines={lines(40_000_000)} />
    );
    expect(await show(facts([{ id: "x", name: "Projector", amountMinor: 1_000_000 }]))).toContain("Extras · Projector");
    await TestRenderer.act(() => tree?.unmount());
    const plain = await show(facts([]));
    expect(plain).toContain("Garden lunch");
    expect(plain).toContain("Courtyard");
    expect(plain).not.toContain("390,000");
  });
});
