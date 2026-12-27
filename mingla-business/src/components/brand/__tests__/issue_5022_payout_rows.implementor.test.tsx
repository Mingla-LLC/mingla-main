/**
 * #5022: on Payments, a long event name never breaks a letter a line or gets
 * cut beside its amount: in larger text the amount goes under it. Drawn from the real
 * screen, at the phone's own text sizes.
 * FAILS ON REVERT: make a payout or waiting row a plain row again, cut its name in large text, or change the row at ordinary text.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import type {
  BrandPayoutScreenDTO,
  PayoutScreenReleaseDTO,
  WaitingSaleGroupDTO,
} from "../../../utils/payoutScreen";

let mockPayout: BrandPayoutScreenDTO | null = null;

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("react-native-svg", () => {
  const C = (): null => null;
  return { __esModule: true, default: C, Path: C, Circle: C, Line: C, Rect: C, G: C };
});
jest.mock("../../../hooks/useBrandPayoutScreen", () => ({
  useBrandPayoutScreen: () => ({ isLoading: false, isError: false, data: mockPayout, refetch: jest.fn() }),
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
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));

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

const screen = (patch: Partial<BrandPayoutScreenDTO>): BrandPayoutScreenDTO => ({
  currency: "ngn", payoutsPaused: false, lifetimeSalesCents: {}, salesThisWeekCents: 0,
  comingToYouCents: 0, paidThisMonthCents: 0, releases: [], waitingSales: [], waitingCents: 0,
  moneyMap: null, ...patch,
});

describe("#5022 Payments: a long event name beside its amount, at every text size", () => {
  const NAME = "Harmattan Club Anniversary Celebrations with the Lantern Room Orchestra";
  /** Styles in lists inside lists, as a phone reads them. */
  const whole = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(9).filter(Boolean));
  const box = (n: Node): boolean => typeof n.type !== "string" && n.props.style !== undefined && typeof n.props.style !== "function";
  test.each([320, 375, 393, 402, 430].flatMap((width) => [1, 1.353, 2.143, 3.571].map((scale) => [width, scale])))("%s wide, text at %s", (width, fontScale) => {
    const native = jest.requireActual("react-native") as typeof import("react-native");
    const size = jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height: 667, scale: 2, fontScale });
    mockPayout = screen({
      waitingSales: [group({ offeringName: NAME })],
      releases: [paid({ offeringName: NAME })],
    });
    let tree!: { root: Node; unmount(): void };
    const nothing = jest.fn();
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <BrandPayoutOverview brandId="b-1" onOpenPayout={nothing} onOpenExplainer={nothing} onOpenBank={nothing} onOpenVerification={nothing} onContactSupport={nothing} onDownloadPayouts={nothing} />,
      );
    });
    const { root } = tree;
    const names = root.findAll((n) => typeof n.type !== "string" && (n.type as { displayName?: string }).displayName === "Text" && textOf(n) === NAME);
    expect(names.length).toBeGreaterThanOrEqual(2);
    const lines = root.findAll((n) => box(n) && whole(n.props.style).flexGrow === (fontScale > 1.25 ? 0 : undefined) && textOf(n).startsWith(NAME) && !textOf(n).includes("₦") && whole(n.props.style).fontSize === undefined);
    expect(new Set(lines.map(textOf)).size).toBe(2);
    const amounts = root.findAll((n) => (n.type as { displayName?: string }).displayName === "Text" && /^(About )?₦/.test(textOf(n)) && whole(n.props.style).fontSize === whole(names[0].props.style).fontSize);
    expect(amounts.length).toBeGreaterThanOrEqual(2);
    for (const one of [...names, ...lines, ...amounts]) {
      const style = whole(one.props.style);
      if (fontScale <= 1.25) {
        // Main's own row.
        if (lines.includes(one)) expect(style).toMatchObject({ flex: 1, minWidth: 0 });
        else expect(one.props.maxFontSizeMultiplier).toBeUndefined();
      } else if (lines.includes(one)) expect(style).toMatchObject({ alignSelf: "stretch", flexShrink: 0, flexBasis: "auto" });
      else expect([one.props.numberOfLines, typeof one.props.maxFontSizeMultiplier]).toEqual([undefined, "number"]);
    }
    TestRenderer.act(() => tree.unmount());
    size.mockRestore();
  });
});
