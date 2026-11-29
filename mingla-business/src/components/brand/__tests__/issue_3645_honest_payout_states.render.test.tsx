/**
 * #3645 honest payout states — Host app copy, rendered.
 *
 *   P1  parser: clears_at → clearsAt; the provider hold stays on_its_way (A1)
 *   P2  every cell of the copy table (row, hero, detail) for late_on_us, the
 *       provider hold with and without a clear date, and sending_today
 *   P3  the late banner names the total of every late payout
 *   P4  the clear date renders in UTC (a Los Angeles device still sees 2 Dec)
 *   P5  Home payout status
 *   P6  every case of the Visits tile (paid-only rate, free claims line)
 *
 * FAILS ON REVERT: removing isProviderHold from the row/hero/detail copy (P2),
 * the late banner copy (P3), timeZone UTC in formatClearDate (P4) or the
 * paid-only Visits footer (P6) turns these red.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
process.env.TZ = "America/Los_Angeles";

import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import type {
  BrandPayoutScreenDTO,
  PayoutScreenReleaseDTO,
} from "../../../utils/payoutScreen";
import type { BrandTrafficRollup } from "../../../services/trafficAnalyticsService";

let mockPayout: BrandPayoutScreenDTO | null = null;
let mockTraffic: BrandTrafficRollup | undefined;

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("react-native-svg", () => {
  const R = jest.requireActual("react") as typeof React;
  const C = (): null => null;
  return { __esModule: true, default: C, Path: C, Defs: C, LinearGradient: C, Stop: C, Circle: C, Line: C, Rect: C, G: C, Polyline: C, Polygon: C, createElement: R.createElement };
});
jest.mock("../../../hooks/useBrandPayoutScreen", () => ({
  useBrandPayoutScreen: () => ({ isLoading: false, isError: false, data: mockPayout, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useTrafficAnalytics", () => ({
  useBrandTrafficRollup: () => ({ data: mockTraffic, isError: false, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useBrandFollowerSummary", () => ({
  useBrandFollowerSummary: () => ({ data: { total: 0, sourcesThisWeek: { brandPage: 0 } }, isError: false, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useReducedMotionNative", () => ({ useReducedMotionNative: () => true }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../ui/GlassCard", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { GlassCard: (p: { children?: React.ReactNode }) => R.createElement(RN.View, null, p.children) };
});
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("../../ui/Icon", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { Icon: (p: { name: string }) => R.createElement(RN.View, { testID: `icon-${p.name}` }) };
});
jest.mock("../../ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../ui/Button", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { Button: (p: { label: string }) => R.createElement(RN.Text, null, p.label) };
});
jest.mock("../../ui/KpiTile", () => ({ KpiTile: () => null }));
jest.mock("../../ui/DesktopCanvas", () => ({ DesktopColumns: () => null }));
jest.mock("../../../wrappers/SmartScrollView", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: (p: { children?: React.ReactNode }) => R.createElement(RN.View, null, p.children) };
});
jest.mock("../../door/tap/TapToPayIcon", () => ({ TapToPayIcon: () => null }));
jest.mock("../../brand/brandSetupAnalytics", () => ({ trackBrandSetup: jest.fn() }));

import { StyleSheet } from "react-native";
import { color } from "../../../constants/designSystem";
import { BrandPayoutOverview } from "../BrandPayoutOverview";
import { BrandPayoutDetailView } from "../BrandPayoutDetailView";
import { BusinessPulsePanel } from "../../home/BusinessPulsePanel";
import {
  formatClearDate,
  isProviderHold,
  parseBrandPayoutScreen,
} from "../../../utils/payoutScreen";
import { visitsConversionLines } from "../../../utils/trafficAnalyticsMath";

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
});
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));
const allText = (root: Node): string[] =>
  root.findAll((n) => typeof n.type !== "string" && (n.type as { displayName?: string }).displayName === "Text")
    .map(textOf);
const mount = (el: React.ReactElement): Node => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(el);
  });
  return (tree as unknown as { root: Node }).root;
};

const CLEARS = "2026-12-02T00:00:00.000Z";
const release = (patch: Partial<PayoutScreenReleaseDTO>): PayoutScreenReleaseDTO => ({
  id: "r-1",
  eventId: null,
  offeringName: "Tinoe’s Yard: 2nd Edition",
  provider: "paystack",
  currency: "ngn",
  ledgerStatus: "pending",
  hostState: "sending_today",
  dueAt: "2026-11-28T13:25:52.000Z",
  releasedAt: null,
  grossCents: 750_000,
  discountCents: 0,
  refundedCents: 0,
  disputedCents: 0,
  minglaFeeCents: 33_750,
  partnerShareCents: 0,
  permanentDebtWithheldCents: 0,
  temporaryDebtWithheldCents: 0,
  maturityRecreditCents: 0,
  netReleaseCents: 716_250,
  cashToBankCents: 0,
  transferFeeCreditCents: 0,
  transferFeeCents: 0,
  stampDutyCents: 0,
  salesCount: 1,
  lastSaleAt: "2026-11-27T13:25:52.000Z",
  bankMask: null,
  clearsAt: null,
  olderPricing: false,
  items: [],
  ...patch,
});
const screen = (releases: PayoutScreenReleaseDTO[], currency = "ngn"): BrandPayoutScreenDTO => ({
  currency,
  payoutsPaused: false,
  lifetimeSalesCents: {},
  salesThisWeekCents: 0,
  comingToYouCents: releases.reduce((sum, r) => sum + r.netReleaseCents, 0),
  paidThisMonthCents: 0,
  releases,
});
const LATE = release({ id: "late-1", hostState: "late_on_us", ledgerStatus: "blocked_balance" });
const HOLD_DATED = release({
  id: "hold-dated", provider: "stripe", currency: "usd", hostState: "on_its_way",
  ledgerStatus: "blocked_balance", clearsAt: CLEARS, netReleaseCents: 4_000,
  dueAt: "2026-11-26T22:20:26.000Z",
});
const HOLD_UNDATED = release({
  id: "hold-undated", provider: "stripe", currency: "usd", hostState: "on_its_way",
  ledgerStatus: "blocked_balance", clearsAt: null, netReleaseCents: 4_000,
  dueAt: "2026-11-26T22:20:26.000Z",
});
const SENDING = release({ id: "sending-1", hostState: "sending_today" });

const overview = (): Node =>
  mount(
    <BrandPayoutOverview
      brandId="b-3645"
      onOpenPayout={() => undefined}
      onOpenExplainer={() => undefined}
      onOpenBank={() => undefined}
      onOpenVerification={() => undefined}
      onContactSupport={() => undefined}
      onDownloadPayouts={() => undefined}
    />,
  );
const detail = (releaseId: string): Node =>
  mount(
    <BrandPayoutDetailView
      brandId="b-3645"
      releaseId={releaseId}
      onBack={() => undefined}
      onOpenSale={() => undefined}
      onOpenBank={() => undefined}
      onOpenVerification={() => undefined}
      onContactSupport={() => undefined}
    />,
  );

describe("P1 — the parser", () => {
  test("clears_at is parsed; a provider hold stays on_its_way and is recognised", () => {
    const raw = {
      currency: "usd",
      payouts_paused: false,
      lifetime_sales_cents: { USD: 4_180 },
      releases: [
        { id: "a", currency: "usd", provider: "stripe", due_at: "2026-11-26T22:20:26Z", host_state: "on_its_way", ledger_status: "blocked_balance", clears_at: CLEARS, net_release_cents: 4_000 },
        { id: "b", currency: "usd", provider: "stripe", due_at: "2026-11-26T22:20:26Z", host_state: "on_its_way", ledger_status: "in_flight", clears_at: null },
        { id: "c", currency: "usd", provider: "stripe", due_at: "2026-11-26T22:20:26Z", host_state: "clearing", ledger_status: "blocked_balance" },
      ],
    };
    const parsed = parseBrandPayoutScreen(raw);
    expect(parsed?.releases.map((r) => r.id)).toEqual(["a", "b"]);
    expect(parsed?.releases[0].clearsAt).toBe(CLEARS);
    expect(parsed?.releases[1].clearsAt).toBeNull();
    expect(isProviderHold(parsed!.releases[0])).toBe(true);
    // An ordinary in-flight payout is not a provider hold.
    expect(isProviderHold(parsed!.releases[1])).toBe(false);
    // A held ledger status alone (older server, no date) still counts.
    expect(isProviderHold(HOLD_UNDATED)).toBe(true);
    expect(isProviderHold(LATE)).toBe(false);
  });
});

describe("P2 — the copy table", () => {
  test("late_on_us: badge, row and hero", () => {
    mockPayout = screen([LATE]);
    const text = allText(overview());
    expect(text).toContain("Late, on us");
    expect(text.some((t) => /^Was due .+\. Running late on our side$/.test(t))).toBe(true);
    expect(text).toContain("Running late on our side. Nothing for you to do");
  });

  test("late_on_us: detail, with Ask about this payout", () => {
    mockPayout = screen([LATE]);
    const text = allText(detail("late-1"));
    expect(text.some((t) => /^Was due .+\. The hold-up is on Mingla’s side, not yours\. Your money is safe, and we’ll tell you the moment it leaves\.$/.test(t))).toBe(true);
    expect(text).toContain("Ask about this payout");
  });

  test("provider hold with a date: On its way badge with a clock, row and hero", () => {
    mockPayout = screen([HOLD_DATED], "usd");
    const root = overview();
    const text = allText(root);
    expect(text).toContain("On its way");
    expect(text).toContain("Clears Wed 2 Dec, then heads to your bank");
    expect(text).toContain("Clears Wed 2 Dec, then reaches your bank in 1–2 business days");
    expect(root.findAll((n) => n.props.testID === "icon-clock").length).toBeGreaterThan(0);
    expect(root.findAll((n) => n.props.testID === "icon-send").length).toBe(0);
    // A provider hold never raises the late banner.
    expect(text).not.toContain("Your payouts are running late");
  });

  test("provider hold with a date: detail", () => {
    mockPayout = screen([HOLD_DATED], "usd");
    const text = allText(detail("hold-dated"));
    expect(text).toContain(
      "A new account’s first payout takes a few extra days to clear. This one clears Wed 2 Dec and goes out by itself, then reaches your bank in 1–2 business days. Nothing for you to do.",
    );
  });

  test("provider hold with no date: row, hero and detail (Q1 copy)", () => {
    mockPayout = screen([HOLD_UNDATED], "usd");
    const text = allText(overview());
    expect(text.filter((t) => t === "Your first payout takes a few extra days to clear").length).toBe(2);
    TestRenderer.act(() => tree?.unmount());
    tree = null;
    const detailText = allText(detail("hold-undated"));
    expect(detailText).toContain(
      "A new account’s first payout takes a few extra days to clear. It goes out by itself once it clears, then reaches your bank in 1–2 business days. Nothing for you to do.",
    );
  });

  test("sending_today: row, hero and detail", () => {
    mockPayout = screen([SENDING]);
    const text = allText(overview());
    expect(text.filter((t) => t === "Due today. It goes out in today’s payout run").length).toBe(2);
    TestRenderer.act(() => tree?.unmount());
    tree = null;
    expect(allText(detail("sending-1"))).toContain("Due today. It goes out in today’s payout run");
  });

  test("an ordinary in-flight payout keeps its Sent copy", () => {
    mockPayout = screen([release({ id: "fly", hostState: "on_its_way", ledgerStatus: "in_flight", bankMask: "••••1422" })]);
    const root = overview();
    expect(allText(root).some((t) => t.startsWith("Sent to ••••1422."))).toBe(true);
    expect(root.findAll((n) => n.props.testID === "icon-send").length).toBeGreaterThan(0);
  });
});

describe("P3 — the late banner", () => {
  test("names the total of every late payout and offers Ask about this payout", () => {
    mockPayout = screen([
      LATE,
      release({ id: "late-2", hostState: "late_on_us", ledgerStatus: "blocked_balance", netReleaseCents: 1_432_500 }),
      HOLD_DATED,
    ]);
    const text = allText(overview());
    expect(text).toContain("Your payouts are running late");
    const body = text.find((t) => t.startsWith("That’s on us, not you."));
    expect(body).toBeDefined();
    expect(body).toMatch(/^That’s on us, not you\. Your .*21,487\.50 is safe and we’ll send it as soon as we can\. We’ll tell you when it leaves\.$/);
    expect(text).toContain("Ask about this payout");
  });
});

describe("P4 — the clear date is shown in UTC", () => {
  test("a Los Angeles device still renders 2 Dec", () => {
    // Prove the device-local date independently of the CI process timezone.
    expect(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        day: "numeric",
      }).format(new Date(CLEARS)),
    ).toBe("1");
    expect(formatClearDate(CLEARS, "row")).toBe("Wed 2 Dec");
    expect(formatClearDate(CLEARS, "short")).toBe("2 Dec");
    expect(formatClearDate("not a date", "row")).toBe("");
  });
});

const pulse = (): Node =>
  mount(
    <BusinessPulsePanel
      brandId="b-3645"
      defaultCurrency="NGN"
      canViewPayments
      liveItems={[]}
      upcomingItems={[]}
      liveMetricsById={{}}
      onScanPress={() => undefined}
      onOpenOffering={() => undefined}
    />,
  );

describe("P5 — Home payout status", () => {
  test("late_on_us reads Late, on us", () => {
    mockTraffic = undefined;
    mockPayout = screen([LATE]);
    expect(allText(pulse())).toContain("Late, on us");
  });
  test("a provider hold reads On its way · clears 2 Dec, never as a warning", () => {
    mockTraffic = undefined;
    mockPayout = screen([HOLD_DATED], "usd");
    const root = pulse();
    expect(allText(root)).toContain("On its way · clears 2 Dec");
    const status = root.findAll((n) =>
      typeof n.type !== "string" && (n.type as { displayName?: string }).displayName === "Text" &&
      textOf(n) === "On its way · clears 2 Dec"
    )[0];
    const flat = StyleSheet.flatten(status.props.style as never) as unknown as { color?: string };
    expect(flat.color).not.toBe(color.warning);
  });
  test("a provider hold with no date reads On its way", () => {
    mockTraffic = undefined;
    mockPayout = screen([HOLD_UNDATED], "usd");
    expect(allText(pulse())).toContain("On its way");
  });
});

const traffic = (totals: { pageViews: number; paidBookings?: number | null; freeClaims?: number | null }): BrandTrafficRollup => {
  const base = {
    pageViews: totals.pageViews, visitors: 500, buttonTaps: 0, checkoutStarts: 0, bookings: 35,
    paidBookings: totals.paidBookings, freeClaims: totals.freeClaims,
    customers: 30, minglaCustomers: 0, minglaVisitors: 0, bookingValue: {}, valueMinglaBrought: {},
    primaryCurrency: "NGN",
  };
  return {
    brandId: "b-3645", authorized: true, range: "30d", totals: base,
    prior: { ...base, pageViews: 0 }, daily: [{ day: "2026-11-28", pageViews: totals.pageViews }],
    sources: [], ctas: [], pages: [], captureStartedAt: "2026-10-01T00:00:00.000Z", windowComplete: true,
  };
};
const visitsTile = (): { text: string[]; label: string } => {
  mockPayout = screen([]);
  const root = pulse();
  const tile = root.findAll((n) => n.props.testID === "business-pulse-visits" && typeof n.props.accessibilityLabel === "string")[0];
  return { text: allText(tile), label: String(tile.props.accessibilityLabel) };
};

describe("P6 — the Visits tile", () => {
  test("Tinoe’s Yard: 7 paid of 871 visits is 0.8% bought, plus the free claims line", () => {
    mockTraffic = traffic({ pageViews: 871, paidBookings: 7, freeClaims: 28 });
    const { text, label } = visitsTile();
    expect(text).toContain("0.8% bought");
    expect(text).toContain("28 free tickets claimed");
    expect(text.some((t) => t.includes("became sales"))).toBe(false);
    expect(label).toBe("871 visits in 30 days. 0.8 percent bought. 28 free tickets claimed. Open analytics");
  });
  test("both counts zero shows 0.0% bought and no free line", () => {
    mockTraffic = traffic({ pageViews: 120, paidBookings: 0, freeClaims: 0 });
    const { text } = visitsTile();
    expect(text).toContain("0.0% bought");
    expect(text.some((t) => t.includes("free"))).toBe(false);
  });
  test("only free claims reads No paid sales yet, with the singular line", () => {
    mockTraffic = traffic({ pageViews: 120, paidBookings: 0, freeClaims: 1 });
    const { text, label } = visitsTile();
    expect(text).toContain("No paid sales yet");
    expect(text).toContain("1 free ticket claimed");
    expect(label).toBe("120 visits in 30 days. No paid sales yet. 1 free ticket claimed. Open analytics");
  });
  test("an older server without the counts hides the line (no made-up rate)", () => {
    mockTraffic = traffic({ pageViews: 120, paidBookings: undefined, freeClaims: undefined });
    const { text, label } = visitsTile();
    expect(text.some((t) => t.includes("% bought") || t.includes("free") || t.includes("No paid"))).toBe(false);
    expect(label).toBe("120 visits in 30 days. Open analytics");
  });
  test("the helper: either count null hides both lines", () => {
    expect(visitsConversionLines(3, null, 100)).toEqual({ boughtLine: null, freeLine: null });
    expect(visitsConversionLines(null, 3, 100)).toEqual({ boughtLine: null, freeLine: null });
    expect(visitsConversionLines(3, 0, 0)).toEqual({ boughtLine: "—% bought", freeLine: null });
    expect(visitsConversionLines(2, 1_234, 100)).toEqual({ boughtLine: "2.0% bought", freeLine: "1,234 free tickets claimed" });
  });
});
