/**
 * #4928 — Host Payments shows money from the moment it is sold, rendered.
 *
 *   W1  waiting (the reported case): hero falls back to the first waiting group,
 *       the WAITING TO BE PAID OUT group lists each group with no chevron and the
 *       "Waiting" pill, and the money map adds up to Home's figure
 *   W2  loading, zero sales, all paid, refund, cash only, two currencies, no bank, late
 *
 * FAILS ON REVERT: without the waiting group / map card / hero fallback the
 * hero reads "New sales will appear here." and none of the waiting copy renders.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
process.env.TZ = "Africa/Lagos";

import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import type {
  BrandPayoutScreenDTO,
  PayoutMoneyMapDTO,
  PayoutScreenReleaseDTO,
  WaitingSaleGroupDTO,
} from "../../../utils/payoutScreen";

let mockPayout: BrandPayoutScreenDTO | null = null;
let mockLoading = false;

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("react-native-svg", () => {
  const C = (): null => null;
  return { __esModule: true, default: C, Path: C, Circle: C, Line: C, Rect: C, G: C };
});
jest.mock("../../../hooks/useBrandPayoutScreen", () => ({
  useBrandPayoutScreen: () => ({ isLoading: mockLoading, isError: false, data: mockPayout, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../ui/GlassCard", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { GlassCard: (p: { children?: React.ReactNode; testID?: string }) => R.createElement(RN.View, { testID: p.testID }, p.children) };
});
jest.mock("../../ui/Icon", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { Icon: (p: { name: string }) => R.createElement(RN.View, { testID: `icon-${p.name}` }) };
});
jest.mock("../../ui/Button", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { Button: (p: { label: string }) => R.createElement(RN.Text, null, p.label) };
});
jest.mock("../../ui/KpiTile", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { KpiTile: (p: { label: string; value: string; sub?: string }) => R.createElement(RN.Text, null, `${p.label}: ${p.value}${p.sub === undefined ? "" : ` (${p.sub})`}`) };
});
jest.mock("../../ui/DesktopCanvas", () => ({ DesktopColumns: () => null }));

import { BrandPayoutOverview } from "../BrandPayoutOverview";

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll(p: (n: Node) => boolean): Node[] }
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { root: Node; unmount(): void };
  act(cb: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: { root: Node; unmount(): void } | null = null;
afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
  mockLoading = false;
});
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));
const render = (): { text: string; root: Node } => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <BrandPayoutOverview
        brandId="b-1"
        onOpenPayout={jest.fn()}
        onOpenExplainer={jest.fn()}
        onOpenBank={jest.fn()}
        onOpenVerification={jest.fn()}
        onContactSupport={jest.fn()}
        onDownloadPayouts={jest.fn()}
      />,
    );
  });
  const root = (tree as unknown as { root: Node }).root;
  const texts = root.findAll((n) => typeof n.type !== "string" && (n.type as { displayName?: string }).displayName === "Text").map(textOf);
  return { text: texts.join(" | "), root };
};

const HOUR = 3_600_000;
const NOW = Date.now();
const iso = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

const group = (patch: Partial<WaitingSaleGroupDTO>): WaitingSaleGroupDTO => ({
  eventId: "e-1",
  surface: "order",
  offeringName: "Rooftop Sessions",
  currency: "ngn",
  salesCount: 2,
  grossCents: 22_000_000,
  refundedCents: 0,
  disputedCents: 0,
  minglaFeeCents: 990_000,
  netCents: 21_010_000,
  firstSoldAt: iso(-20 * HOUR),
  lastSoldAt: iso(-20 * HOUR),
  // Already due (not late) so it reads "today" at any hour and in any time zone.
  expectedAt: iso(-HOUR),
  late: false,
  feeKnown: true,
  ...patch,
});

const paid = (patch: Partial<PayoutScreenReleaseDTO> = {}): PayoutScreenReleaseDTO => ({
  id: "r-paid", eventId: "e-1", offeringName: "Rooftop Sessions", provider: "paystack", currency: "ngn",
  ledgerStatus: "released", hostState: "paid", dueAt: iso(-11 * 24 * HOUR), releasedAt: iso(-11 * 24 * HOUR),
  grossCents: 6_000_000, discountCents: 0, refundedCents: 0, disputedCents: 0, minglaFeeCents: 270_000,
  partnerShareCents: 0, permanentDebtWithheldCents: 0, temporaryDebtWithheldCents: 0, maturityRecreditCents: 0,
  netReleaseCents: 5_730_000, cashToBankCents: 5_720_000, transferFeeCreditCents: 0, transferFeeCents: 5_000,
  stampDutyCents: 5_000, salesCount: 1, lastSaleAt: iso(-12 * 24 * HOUR), bankMask: "••••4821", clearsAt: null,
  olderPricing: false, items: [], ...patch,
});

const map = (patch: Partial<PayoutMoneyMapDTO>): PayoutMoneyMapDTO => ({
  currency: "ngn", paidToBankCents: 0, onItsWayCents: 0, waitingCents: 0, keptByYouCents: 0,
  paidDirectlyCents: 0, refundedCents: 0, minglaFeeCents: 0, bankCostsCents: 0, lifetimeCents: 0, ...patch,
});

const screen = (patch: Partial<BrandPayoutScreenDTO>): BrandPayoutScreenDTO => ({
  currency: "ngn", payoutsPaused: false, lifetimeSalesCents: {}, salesThisWeekCents: 0,
  comingToYouCents: 0, paidThisMonthCents: 0, releases: [], waitingSales: [], waitingCents: 0,
  moneyMap: null, ...patch,
});

const waitingCase = (): BrandPayoutScreenDTO => screen({
  lifetimeSalesCents: { NGN: 34_000_000 },
  comingToYouCents: 26_740_000,
  paidThisMonthCents: 5_720_000,
  releases: [paid()],
  waitingSales: [
    group({}),
    group({ salesCount: 1, grossCents: 6_000_000, minglaFeeCents: 270_000, netCents: 5_730_000,
      firstSoldAt: iso(-2 * HOUR), lastSoldAt: iso(-2 * HOUR), expectedAt: iso(22 * HOUR + 26 * HOUR) }),
  ],
  waitingCents: 26_740_000,
  moneyMap: map({ paidToBankCents: 5_720_000, waitingCents: 26_740_000, minglaFeeCents: 1_530_000,
    bankCostsCents: 10_000, lifetimeCents: 34_000_000 }),
});

describe("#4928 Payments: waiting sales", () => {
  test("W1 the reported case: hero, waiting group, map card", () => {
    mockPayout = waitingCase();
    const { text, root } = render();
    expect(text).toContain("NEXT PAYOUT");
    expect(text).toContain("₦210,100.00");
    expect(text).toContain("Expected today, about a day after the sale");
    // #4928: the tile says the total already includes the next payout, after fees.
    expect(text).toContain("Total coming to you: ₦267,400.00 (Next payout included · after fees)");
    expect(text).toContain("WAITING TO BE PAID OUT");
    expect(text).toContain("₦267,400.00");
    expect(text).toContain("2 sales · sold");
    expect(text).toMatch(/Expected today, /);
    expect(text).toContain("Waiting");
    expect(text).toContain("Sales join a payout about a day after they’re paid.");
    // Waiting rows are information only: no chevron, not pressable.
    const rows = root.findAll((n) => n.props.testID === "payout-waiting-row" && typeof n.type !== "string");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.findAll((n) => n.props.testID === "icon-chevR")).toHaveLength(0);
      expect(row.props.onPress).toBeUndefined();
    }
    expect(text).toContain("WHERE YOUR SALES ARE");
    expect(text).toContain("₦340,000.00 sold");
    expect(text).toContain("Paid to your bank");
    expect(text).toContain("Waiting to be paid out");
    expect(text).toContain("3 sales · expected by");
    expect(text).toContain("Mingla’s 4.5%");
    expect(text).toContain("₦15,300.00");
    expect(text).toContain("Bank transfer costs");
    expect(text).toContain("Your sales (as on Home)");
    expect(text).not.toContain("On its way");
    expect(text).not.toContain("New sales will appear here.");
  });

  test("W2 loading keeps the skeleton", () => {
    mockLoading = true;
    mockPayout = null;
    const { root } = render();
    expect(root.findAll((n) => n.props.testID === "payout-overview-loading").length).toBeGreaterThan(0);
  });

  test("W2 zero sales: existing copy, no map card", () => {
    mockPayout = screen({});
    const { text } = render();
    expect(text).toContain("New sales will appear here.");
    expect(text).toContain("No payouts yet");
    expect(text).not.toContain("WHERE YOUR SALES ARE");
    expect(text).not.toContain("WAITING TO BE PAID OUT");
  });

  test("W2 all paid out", () => {
    mockPayout = screen({ releases: [paid()], lifetimeSalesCents: { NGN: 6_000_000 },
      moneyMap: map({ paidToBankCents: 5_720_000, minglaFeeCents: 270_000, bankCostsCents: 10_000, lifetimeCents: 6_000_000 }) });
    const { text } = render();
    expect(text).toContain("You’re all paid up. New sales will appear here.");
    expect(text).toContain("₦60,000.00 sold");
  });

  test("W2 a refund: the map is headed by what buyers paid", () => {
    mockPayout = { ...waitingCase(), moneyMap: map({ paidToBankCents: 5_720_000, waitingCents: 26_740_000,
      refundedCents: 6_000_000, minglaFeeCents: 1_530_000, bankCostsCents: 10_000, lifetimeCents: 34_000_000 }) };
    const { text } = render();
    expect(text).toContain("₦400,000.00 paid by buyers");
    expect(text).toContain("Refunded to buyers");
    expect(text).toContain("Your sales after refunds (as on Home)");
  });

  test("W2 cash at the door only", () => {
    mockPayout = screen({ lifetimeSalesCents: { NGN: 9_000_000 }, moneyMap: map({ keptByYouCents: 9_000_000, lifetimeCents: 9_000_000 }) });
    const { text } = render();
    expect(text).toContain("Nothing to pay out. Cash sales stay with you.");
    expect(text).toContain("Cash and venue-collected sales stay with you, so they never become a payout.");
    expect(text).toContain("Kept by you");
  });

  test("W2 two currencies: one line names the other", () => {
    mockPayout = { ...waitingCase(), lifetimeSalesCents: { NGN: 34_000_000, USD: 125_000 } };
    const { text } = render();
    expect(text).toContain("Also sold $1,250.00 in USD. This page shows NGN.");
  });

  test("W2 no bank: the hero sums waiting sales and rows say add a bank", () => {
    mockPayout = { ...waitingCase(), releases: [paid({ id: "r-wait", hostState: "waiting_for_bank", ledgerStatus: "pending",
      releasedAt: null, netReleaseCents: 1_000_000, cashToBankCents: 0, dueAt: iso(-HOUR) })] };
    const { text } = render();
    expect(text).toContain("WAITING FOR YOUR BANK");
    expect(text).toContain("₦277,400.00");
    expect(text).toContain("Add a bank and it goes out in the next payout run");
  });

  test("W2 late: a waiting group over 48 h reads Late, on us and joins the late banner", () => {
    mockPayout = { ...waitingCase(), waitingSales: [group({ late: true, firstSoldAt: iso(-50 * HOUR),
      lastSoldAt: iso(-50 * HOUR), expectedAt: iso(-26 * HOUR) })], waitingCents: 21_010_000 };
    const { text } = render();
    expect(text).toContain("Late, on us");
    expect(text).toContain("Running late on our side");
    expect(text).toContain("Your payouts are running late");
    expect(text).toContain("Your ₦210,100.00 is safe");
  });

  test("W2 a sale with no fee recorded reads About", () => {
    mockPayout = { ...waitingCase(), waitingSales: [group({ feeKnown: false })], waitingCents: 21_010_000 };
    const { text } = render();
    expect(text).toContain("About ₦210,100.00");
  });
});
