/**
 * #5022: money lines and CSV files load on use, outside the web page's first
 * download, and a part that can't load is never a blank or a silent failure.
 * FAILS ON REVERT: import one of them from a screen directly, show nothing
 * while it loads, or drop the message when it can't.
 */
import React from "react";
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { Text } from "react-native";
import examples from "@mingla/offering-rendering/orderMoneyLines.examples.json";
import { readOrderMoneyLines, type OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

let mockChunkFails = true;
jest.mock("../orderMoneyChunk", () => {
  if (mockChunkFails) throw new Error("chunk did not load");
  return { HostOrderMoney: () => "the lines", OrderMoneyLinesView: () => "the lines", OrderMoneyReceipt: () => "the lines" };
});
const mockExport = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../utils/guestCsvDayOrder", () => ({ exportCsvText: (...a: unknown[]) => mockExport(...a) }));
jest.mock("../../../services/discountService", () => ({
  fetchDiscountReport: async () => ({ orders: 0, revenueCents: 0, amountGivenAwayCents: 0, firstTimeBuyerPercent: 0, discounts: [], currency: "USD" }),
  fetchDiscountReportBuyers: async () => [],
}));
jest.mock("../../../analytics/discountAnalytics", () => ({ captureDiscountEvent: jest.fn() }));
jest.mock("../../../hooks/useBrandPayoutScreen", () => ({
  useBrandPayoutScreen: () => ({ data: { releases: [], currency: "USD" }, isLoading: false, isError: false }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../../ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../ui/Button", () => ({ Button: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: (p: { children?: React.ReactNode }) => p.children }));
jest.mock("../../ui/DesktopCanvas", () => ({ DesktopColumns: () => null }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrandFinanceReportsView } from "../../brand/BrandFinanceReportsView";
import { DiscountReportView } from "../../discounts/DiscountReportView";
import { LazyBuyerOrderMoney, LazyHostOrderMoney, LazyOrderMoneyReceipt } from "../LazyOrderMoney";

interface Node { props: Record<string, unknown> }
interface Tree { root: { findAll: (f: (n: Node) => boolean) => Node[] }; toJSON: () => unknown; unmount: () => void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => Tree;
};
let tree: Tree | null = null;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await TestRenderer.act(() => new Promise<void>((done) => setTimeout(done, 0)));
  }
};
/** The first paint, before anything loads: not awaited on purpose. */
const first = (node: React.ReactElement): void => {
  void TestRenderer.act(() => { tree = TestRenderer.create(node); });
};
const seen = (): string => JSON.stringify(tree!.toJSON());
const button = (label: string): Node =>
  tree!.root.findAll((n) => n.props.label === label && typeof n.props.onPress === "function")[0]!;

const money = readOrderMoneyLines(examples.ticket) as OrderMoneyLines;
const colors = { text: "#111", muted: "#555", line: "#ddd" };
const earlier = <Text>earlier display</Text>;

beforeEach(() => {
  mockExport.mockReset();
  for (const kind of ["warn", "error"] as const) jest.spyOn(console, kind).mockImplementation(() => undefined);
});
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe("#5022 a money part that is loading or can't load", () => {
  test.each([
    ["a buyer's page", <LazyBuyerOrderMoney key="b" money={money} colors={colors}>{earlier}</LazyBuyerOrderMoney>],
    ["a shared guest screen", <LazyOrderMoneyReceipt key="r" money={money} colors={colors} formatAmount={String}>{earlier}</LazyOrderMoneyReceipt>],
  ])("%s shows the earlier display throughout", async (_name, node) => {
    first(node);
    expect(seen()).toContain("earlier display");
    await flush();
    expect(seen()).toContain("earlier display");
    expect(console.warn).toHaveBeenCalled();
  });

  test("a host screen is never blank, then keeps its earlier display", async () => {
    first(<LazyHostOrderMoney kind="ticket" id="o" version="1">{earlier}</LazyHostOrderMoney>);
    expect(tree!.toJSON()).not.toBeNull();
    await flush();
    expect(seen()).toContain("earlier display");
  });

  test("a host sheet with no earlier display says so, and trying again works", async () => {
    first(<LazyHostOrderMoney kind="ticket" id="o" version="1" />);
    expect(seen()).toContain("Loading what was paid…");
    await flush();
    expect(seen()).toContain("Something broke.");
    mockChunkFails = false;
    await TestRenderer.act(() => { (button("Try again").props.onPress as () => void)(); });
    await flush();
    expect(seen()).toContain("the lines");
  });
});

describe("#5022 an export that can't be made says so", () => {
  const failed = (): unknown =>
    tree!.root.findAll((n) => n.props.kind === "error" && "visible" in n.props)[0]?.props.visible;
  const views: [string, string, React.ReactElement][] = [
    ["payouts", "Payouts CSV", <BrandFinanceReportsView key="f" brand={{ id: "b", displayName: "Harmattan Club" } as never} onBack={() => undefined} />],
    ["discount buyers", "Export buyer CSV", <DiscountReportView key="d" brandId="b" rank={60} />],
  ];
  test.each(views)("%s", async (_name, label, view) => {
    await TestRenderer.act(() => {
      tree = TestRenderer.create(<QueryClientProvider client={new QueryClient()}>{view}</QueryClientProvider>);
    });
    await flush();
    mockExport.mockRejectedValueOnce(new Error("chunk did not load"));
    await TestRenderer.act(() => { (button(label).props.onPress as () => void)(); });
    await flush();
    expect(failed()).toBe(true);

    mockExport.mockResolvedValueOnce({ method: "downloaded" });
    await TestRenderer.act(() => { (button(label).props.onPress as () => void)(); });
    await flush();
    expect(mockExport).toHaveBeenCalledTimes(2);
    expect(failed()).toBe(false);
  });
});

describe("#5022 one door to each part", () => {
  const root = resolve(__dirname, "../../../../..");
  const files = ["mingla-business/src", "mingla-business/app", "packages/brand-rendering", "packages/offering-rendering"]
    .flatMap((dir) => (readdirSync(join(root, dir), { recursive: true }) as string[]).map((f) => join(dir, f)))
    .filter((f) => /\.tsx?$/.test(f) && !/__tests__|node_modules|\.test\./.test(f))
    .map((f) => ({ f, code: readFileSync(join(root, f), "utf8") }));
  /** Files that pull `name` into their own chunk: import or re-export, not `import type`, not import(). */
  const staticUsers = (name: string): string[] =>
    files.filter(({ code }) =>
      [...code.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)].some((m) => m[1]!.endsWith(`/${name}`)))
      .map(({ f }) => f.split("/").pop()!);

  test.each([
    ["guestCsvExport", ["guestCsvDayOrder.ts"]],
    ["guestCsvDayOrder", []],
    ["orderMoneyChunk", []],
    ["OrderMoneyLinesView", ["orderMoneyChunk.ts"]],
    ["OrderMoneyReceipt", ["orderMoneyChunk.ts"]],
    ["orderMoneyService", ["OrderMoneyLinesView.tsx", "orderMoneyChunk.ts"]],
  ])("%s is pulled in only by its door", (name, doors) => {
    expect(staticUsers(name)).toEqual(doors);
  });
});
