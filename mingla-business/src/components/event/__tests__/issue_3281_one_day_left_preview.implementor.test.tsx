/**
 * issue #3281 (one-day-left events) — Host's preview follows the public page's
 * rule, so it never shows an error buyers won't see (or the other way round):
 *   - per-day, one live date: no day box, multiplier 1, Get tickets goes on;
 *   - per-day, one live date beside a cancelled one: the same;
 *   - all-days pass, one date: the day box lists it and the button goes on;
 *   - zero dates: still blocked with "We couldn't load the event days.".
 * Harness shared with #3344 (probes for the Foundation wrapper and chooser).
 *
 * Fails on revert: restore `occurrences.length > 1 ? "ready" : "error"` and
 * the one-date cases are blocked again.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

import type { PublicEventProps } from "@mingla/offering-rendering";
import type { PublicEventOccurrence } from "../../../services/publicEventOccurrencesService";
import { multiDatePricingNote } from "../../../utils/multiDatePricingMode";

const mockLayout = { isDesktop: false };

jest.mock("@mingla/offering-rendering", () => {
  // The barrel is mapped to the real-helpers manual mock; keep those helpers
  // and swap only the two things this suite reads.
  const actual = jest.requireActual("@mingla/offering-rendering") as Record<string, unknown>;
  const ReactLocal = jest.requireActual("react") as typeof React;
  return {
    ...actual,
    EventTicketBox: (props: Record<string, unknown>) =>
      ReactLocal.createElement("TicketBoxProbe", props),
    useResponsiveLayout: () => mockLayout,
  };
});
jest.mock("../FoundationEventPreview", () => ({
  // Mount the desktop sticky panel as a child so its ticket box is in the tree.
  FoundationEventPreview: (props: Record<string, unknown>) =>
    React.createElement("FoundationProbe", props, props.stickyPanel as React.ReactNode),
}));
jest.mock("../MultiDateDayChooser", () => ({
  MultiDateDayChooser: (): null => null,
}));
jest.mock("../../../theme/useThemeFont", () => ({ useThemeFont: (): void => undefined }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// eslint-disable-next-line import/first
import { DraftEventFoundationPreview } from "../DraftEventFoundationPreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Probe = { props: Record<string, unknown> };
type Tree = {
  root: { findAllByType: (type: string) => Probe[] };
  unmount: () => void;
};
// The repo intentionally carries no react-test-renderer declarations.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Tree;
  act: (fn: () => void | Promise<void>) => Promise<void>;
};

const ticket = (priceGbp: number | null, isFree = false) => ({
  id: `tier-${priceGbp ?? "free"}`,
  name: "Day pass",
  description: null,
  priceGbp,
  priceAllInGbp: priceGbp,
  currency: "USD",
  isFree,
  isUnlimited: true,
  capacity: null,
  visibility: "public",
  passwordProtected: false,
  password: null,
  saleStartAt: null,
  saleEndAt: null,
  approvalRequired: false,
  waitlistEnabled: false,
  availableAt: "online",
  displayOrder: 0,
});

const event = (tickets: ReturnType<typeof ticket>[]): PublicEventProps =>
  ({
    id: "event-3344",
    name: "Two Day Demo",
    status: "published",
    currency: "USD",
    tickets,
    coverMediaUrl: null,
    coverMediaType: null,
    themeOverrides: null,
  }) as unknown as PublicEventProps;

const days: PublicEventOccurrence[] = [
  { id: "day-1", startAt: "2026-10-13T18:00:00Z", endAt: "2026-10-13T23:00:00Z" },
  { id: "day-2", startAt: "2026-10-14T18:00:00Z", endAt: "2026-10-14T23:00:00Z" },
] as unknown as PublicEventOccurrence[];

const onCheckout = jest.fn();
const onBlocked = jest.fn();

const mount = async (input: {
  tickets: ReturnType<typeof ticket>[];
  isMultiDate: boolean;
  mode: "per_day" | "all_days";
  occurrences?: PublicEventOccurrence[];
}): Promise<Tree> => {
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      <DraftEventFoundationPreview
        event={event(input.tickets)}
        brand={null}
        occurrences={input.occurrences ?? days}
        isMultiDate={input.isMultiDate}
        multiDatePricingMode={input.mode}
        refundPolicy={null}
        onClose={() => undefined}
        onShare={() => undefined}
        onCheckout={onCheckout}
        onBlocked={onBlocked}
      />,
    );
  });
  return tree;
};

type FoundationProps = {
  leadingPurchaseSection: unknown;
  priceMultiplier: number;
  purchaseReady: boolean;
  onProceedToCart: () => void;
};
const foundation = (tree: Tree): FoundationProps =>
  tree.root.findAllByType("FoundationProbe")[0]!.props as unknown as FoundationProps;

const lagos: PublicEventOccurrence[] = [days[1]!];

describe("#3281 preview: one day left sells like a one-day event", () => {
  beforeEach(() => {
    mockLayout.isDesktop = false;
    onCheckout.mockClear();
    onBlocked.mockClear();
  });

  test("per-day, one live date: no day box, multiplier 1, the button goes on", async () => {
    const tree = await mount({ tickets: [ticket(35)], isMultiDate: true, mode: "per_day", occurrences: lagos });
    const f = foundation(tree);
    expect(f.leadingPurchaseSection).toBeNull();
    expect(f.priceMultiplier).toBe(1);
    expect(f.purchaseReady).toBe(true);
    await TestRenderer.act(() => f.onProceedToCart());
    expect(onCheckout).toHaveBeenCalledTimes(1);
    expect(onBlocked).not.toHaveBeenCalled();
    await TestRenderer.act(() => tree.unmount());
  });

  test("per-day, one live date beside a cancelled one: the same", async () => {
    const withCancelled = [
      { ...days[0]!, cancelled: true },
      days[1]!,
    ] as unknown as PublicEventOccurrence[];
    const tree = await mount({ tickets: [ticket(35)], isMultiDate: true, mode: "per_day", occurrences: withCancelled });
    expect(foundation(tree).leadingPurchaseSection).toBeNull();
    expect(foundation(tree).purchaseReady).toBe(true);
    await TestRenderer.act(() => tree.unmount());
  });

  test("all-days pass, one date: the day box lists it and the button goes on", async () => {
    const tree = await mount({ tickets: [ticket(35)], isMultiDate: true, mode: "all_days", occurrences: lagos });
    const f = foundation(tree);
    expect(f.leadingPurchaseSection).not.toBeNull();
    expect(f.purchaseReady).toBe(true);
    await TestRenderer.act(() => tree.unmount());
  });

  test("zero dates: still blocked with the load error", async () => {
    const tree = await mount({ tickets: [ticket(35)], isMultiDate: true, mode: "per_day", occurrences: [] });
    const f = foundation(tree);
    expect(f.purchaseReady).toBe(false);
    await TestRenderer.act(() => f.onProceedToCart());
    expect(onCheckout).not.toHaveBeenCalled();
    expect(onBlocked).toHaveBeenCalledWith("We couldn’t load the event days.");
    await TestRenderer.act(() => tree.unmount());
  });

  test("two dates are unchanged: a day must be chosen", async () => {
    const tree = await mount({ tickets: [ticket(35)], isMultiDate: true, mode: "per_day" });
    const f = foundation(tree);
    expect(f.leadingPurchaseSection).not.toBeNull();
    expect(f.purchaseReady).toBe(false);
    await TestRenderer.act(() => tree.unmount());
  });
});
