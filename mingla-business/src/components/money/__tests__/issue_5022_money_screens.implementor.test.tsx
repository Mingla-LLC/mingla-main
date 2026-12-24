/**
 * #5022: the host's finance report, payout, results, order list and swap
 * screens. FAILS ON REVERT: subtract the discount from "Buyers paid" again,
 * add two currencies together, or work out a swap's refund on the screen.
 */
import React from "react";
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "@mingla/offering-rendering/orderMoneyLines.examples.json";
import { readOrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

import { payoutSalesLabel, type PayoutScreenReleaseDTO } from "../../../utils/payoutScreen";
import type { OrderRecord } from "../../../store/orderStore";

const mockInvoke = jest.fn<(...args: unknown[]) => Promise<unknown>>();
let mockReleases: PayoutScreenReleaseDTO[] = [];
let mockReport: unknown = null;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: jest.fn(), functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } },
}));
jest.mock("../../../services/discountService", () => ({
  fetchDiscountReport: async () => mockReport,
  fetchDiscountReportBuyers: async () => [],
}));
jest.mock("../../../hooks/useBrandPayoutScreen", () => ({
  useBrandPayoutScreen: () => ({ isLoading: false, isError: false, data: { currency: "USD", releases: mockReleases }, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../ui/Button", () => ({ Button: () => null }));
jest.mock("../../ui/GlassCard", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { GlassCard: (p: { children?: React.ReactNode }) => R.createElement(RN.View, null, p.children) };
});
jest.mock("../../ui/DesktopCanvas", () => ({ DesktopColumns: () => null }));

import { BrandFinanceReportsView } from "../../brand/BrandFinanceReportsView";
import { DiscountReportView } from "../../discounts/DiscountReportView";
import { OrderListCard } from "../../orders/OrderListCard";
import { swapChoice } from "../../venue/stock/stockModel";
import { parseOrderSoldOut } from "../../../services/venueStockService";
import { ReferralOfferRefusal, writeReferralOffer } from "../../../services/referralService";

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll: (f: (n: Node) => boolean) => Node[] }
interface Tree { root: Node; unmount: () => void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => Tree;
};
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
let tree: Tree | null = null;
const show = async (node: React.ReactElement): Promise<string> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await TestRenderer.act(() => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  for (let i = 0; i < 4; i += 1) {
    await TestRenderer.act(() => new Promise<void>((done) => setTimeout(done, 0)));
  }
  return textOf(tree!.root).replace(/\s+/g, " ");
};
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
});

const release = (id: string, patch: Partial<PayoutScreenReleaseDTO>): PayoutScreenReleaseDTO => ({
  id, offeringName: "Harmattan Night", provider: "paystack", currency: "USD", hostState: "waiting",
  dueAt: "2028-05-01T10:00:00Z", releasedAt: null, grossCents: 8000, discountCents: 2000, refundedCents: 0,
  disputedCents: 0, minglaFeeCents: 400, permanentDebtWithheldCents: 0, temporaryDebtWithheldCents: 0,
  maturityRecreditCents: 0, transferFeeCents: 0, stampDutyCents: 0, transferFeeCreditCents: 0,
  netReleaseCents: 7600, cashToBankCents: 7600, ...patch,
} as PayoutScreenReleaseDTO);

describe("#5022 finance report", () => {
  test("naira and dollars each have their own totals, and the discount is a note", async () => {
    mockReleases = [release("a", {}), release("b", { currency: "NGN", grossCents: 500_000, discountCents: 0, netReleaseCents: 475_000, minglaFeeCents: 25_000 })];
    const text = await show(<BrandFinanceReportsView brand={{ id: "b", displayName: "Harmattan Club" } as never} onBack={jest.fn()} {...({} as object)} />);
    expect(text).toContain("$76.00");
    expect(text).toContain("₦4,750.00");
    expect(text).toContain("You gave $20.00 in discounts. It’s already out of what buyers paid.");
    expect(text).not.toContain("−$20.00");
    expect(text).not.toContain("4,826"); // the two added together
  });
  test("a payout with no sales count or bank says nothing, not a loose word", async () => {
    mockReleases = [release("a", { salesCount: undefined, bankMask: undefined })];
    const text = await show(<BrandFinanceReportsView brand={{ id: "b", displayName: "Harmattan Club" } as never} onBack={jest.fn()} {...({} as object)} />);
    expect(text).toContain("Harmattan Night");
    expect(text).not.toMatch(/undefined|null| sales? ·|NaN/);
    expect([payoutSalesLabel(1), payoutSalesLabel(3), payoutSalesLabel(0), payoutSalesLabel(undefined), payoutSalesLabel(null), payoutSalesLabel(Number.NaN)])
      .toEqual(["1 sale", "3 sales", "0 sales", null, null, null]);
  });
});

describe("#5022 discount results", () => {
  const totals = (patch: object): object => ({
    orders: 1, revenueCents: 8000, amountGivenAwayCents: 2000, firstTimeBuyerPercent: 0, discounts: [], ...patch,
  });
  test("one section per currency, with the currency's own symbol", async () => {
    mockReport = totals({ byCurrency: [totals({ currency: "USD" }), totals({ currency: "NGN", revenueCents: 500_000 })] });
    const text = await show(<DiscountReportView brandId="b" rank={60} />);
    expect(text).toContain("$80.00");
    expect(text).toContain("₦5,000.00");
  });
  test("an older server's answer still shows, with no made-up symbol", async () => {
    mockReport = totals({});
    const text = await show(<DiscountReportView brandId="b" rank={60} />);
    expect(text).toContain("80.00");
    expect(text).not.toMatch(/[$£₦]/);
  });
});

describe("#5022 order list", () => {
  const order = {
    id: "a", eventId: "e", brandId: "b", buyer: { name: "Ada", email: "a@example.com", phone: "", marketingOptIn: false },
    lines: [], totalGbpAtPurchase: 1, currency: "USD", paymentMethod: "card", paidAt: "2028-05-01T10:00:00Z",
    status: "paid", refundedAmountGbp: 0, refunds: [], cancelledAt: null, lastSeenEventUpdatedAt: "",
  } as OrderRecord;
  test("the tag and amount are the server's; without them there is no tag", async () => {
    const withMoney = await show(<OrderListCard order={order} onPress={jest.fn()} money={readOrderMoneyLines(examples.ticket)} />);
    expect(withMoney).toContain("−$30.00 off");
    expect(withMoney).toContain("$92.69");
    await TestRenderer.act(() => tree?.unmount());
    expect(await show(<OrderListCard order={order} onPress={jest.fn()} />)).not.toContain("off");
  });
  test("a plan shows what is paid so far of the total, with the same decimals", async () => {
    const plan = readOrderMoneyLines(examples.paymentPlan)!;
    expect(plan.paidMinor % 100).toBe(0); // a whole amount used to lose its ".00"
    const text = await show(<OrderListCard order={{ ...order, totalGbpAtPurchase: plan.paidMinor / 100 }} onPress={jest.fn()} money={plan} />);
    expect(text).toContain("$548.00");
    expect(text).toContain("of $1,104.00");
  });
  test("nothing left to pay, or no lines, means no 'of'", async () => {
    expect(await show(<OrderListCard order={order} onPress={jest.fn()} money={readOrderMoneyLines(examples.ticket)} />)).not.toContain(" of ");
    await TestRenderer.act(() => tree?.unmount());
    const older = await show(<OrderListCard order={{ ...order, totalGbpAtPurchase: 548 }} onPress={jest.fn()} />);
    expect(older).toContain("$548.00");
    expect(older).not.toContain(" of ");
  });
});

describe("#5022 swapping a sold-out item", () => {
  const line = { quantity: 1, lineTotalMinor: 2600, station: "kitchen", paidMinor: 2340, swapBackMinor: { soup: 540, salad: 0 } };
  test("shows the server's own figure for that item", () => {
    expect(swapChoice(line, { menuItemId: "soup", priceMinor: 2000, station: "kitchen" })).toEqual({ kind: "cheaper", backMinor: 540 });
  });
  test("an item dearer than what was paid, under the full price, gives nothing back", () => {
    expect(swapChoice(line, { menuItemId: "salad", priceMinor: 2500, station: "kitchen" })).toEqual({ kind: "same" });
  });
  test("still never dearer than the full price, and an older server keeps the older rule", () => {
    expect(swapChoice(line, { menuItemId: "steak", priceMinor: 2700, station: "kitchen" })).toEqual({ kind: "dearer" });
    expect(swapChoice({ quantity: 1, lineTotalMinor: 2600, station: "kitchen" }, { menuItemId: "soup", priceMinor: 2000, station: "kitchen" }))
      .toEqual({ kind: "cheaper", backMinor: 600 });
  });
  test("a malformed answer is dropped, not guessed", () => {
    const parsed = parseOrderSoldOut({ items: [{ itemId: "x", name: "Meal", quantity: 1, lineTotalMinor: 2600, paidMinor: "2340", swapBackMinor: { soup: "a lot", salad: 0 } }], lines: [] });
    expect(JSON.stringify(parsed ?? {})).not.toContain("a lot");
  });
});

describe("#5022 voucher rewards", () => {
  test("a refusal reaches the host in the server's words", async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("Edge Function returned a non-2xx status code"), {
        context: new Response(JSON.stringify({ error: "voucher_reward_unavailable", message: "Voucher rewards aren't available yet. Choose cash or a perk instead." })),
      }),
    });
    const failure = await (writeReferralOffer as (...a: unknown[]) => Promise<unknown>)("create", { brandId: "b" }).then(() => null, (e: unknown) => e);
    expect(failure).toBeInstanceOf(ReferralOfferRefusal);
    expect((failure as ReferralOfferRefusal).words).toBe("Voucher rewards aren't available yet. Choose cash or a perk instead.");
  });
  test("any other failure is not shown as a refusal", async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("x"), { context: new Response(JSON.stringify({ error: "toString" })) }),
    });
    const failure = await (writeReferralOffer as (...a: unknown[]) => Promise<unknown>)("create", { brandId: "b" }).then(() => null, (e: unknown) => e);
    expect(failure).not.toBeInstanceOf(ReferralOfferRefusal);
  });
});
