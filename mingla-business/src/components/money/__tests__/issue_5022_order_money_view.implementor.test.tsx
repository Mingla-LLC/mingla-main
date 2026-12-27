/**
 * #5022: one order's money on the host app and buyer web is the server's
 * lines, shown once. FAILS ON REVERT: take a discount off a paid line again,
 * show a discount off nothing, or show an empty panel when the server can't
 * answer.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as native from "react-native";
import { StyleSheet, Text } from "react-native";
import examples from "@mingla/offering-rendering/orderMoneyLines.examples.json";
import { orderMoneyRowFit } from "@mingla/offering-rendering/orderMoneyRows";
import { readOrderMoneyLines, type OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));

import { fetchOrderMoney } from "../../../services/orderMoneyService";
import { useOrderMoney } from "../../../hooks/useOrderMoney";
import { HostOrderMoney, OrderMoneyLinesView } from "../OrderMoneyLinesView";
import { OrderMoneyReceipt } from "../../../../../packages/brand-rendering/OrderMoneyReceipt";

interface Node { props: Record<string, unknown> }
interface Tree { root: { findAll: (f: (n: Node) => boolean) => Node[] }; unmount: () => void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => Tree;
};

const colors = { text: "#111", muted: "#555", line: "#ddd" };
const read = (value: unknown): OrderMoneyLines => {
  const money = readOrderMoneyLines(value);
  if (money === null) throw new Error("example not readable");
  return money;
};
let tree: Tree | null = null;
const show = async (node: React.ReactElement): Promise<string[]> => {
  await TestRenderer.act(() => { tree = TestRenderer.create(node); });
  for (let i = 0; i < 4; i += 1) {
    await TestRenderer.act(() => new Promise<void>((done) => setTimeout(done, 0)));
  }
  return labels();
};
const labels = (): string[] => [
  ...new Set(tree!.root.findAll((n) => typeof n.props.accessibilityLabel === "string")
    .map((n) => String(n.props.accessibilityLabel))),
];

beforeEach(() => { mockRpc.mockReset(); jest.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(async () => {
  await TestRenderer.act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe("#5022 order money lines", () => {
  test("three discounts: each named once, items show paid with the list price beside", async () => {
    const seen = await show(<OrderMoneyLinesView money={read(examples.ticket)} buyer colors={colors} />);
    expect(seen).toEqual([
      "2 × General: $70.00, full price $100.00",
      "1 × Add-on: Parking: $12.00",
      "Full price: $112.00",
      "Harmattan ten (HARMA10): −$10.00",
      "Happy hour: −$15.00",
      "Early friends: −$5.00",
      "Fees and tax: $10.69",
      "You paid: $92.69",
      "Refunded: −$20.00",
    ]);
  });

  test("a plan part paid says what was paid and what is still to pay", async () => {
    const seen = await show(<OrderMoneyLinesView money={read(examples.paymentPlan)} buyer={false} colors={colors} />);
    expect(seen).toContain("Order total: $1,104.00");
    expect(seen).toContain("Paid so far: $548.00");
    expect(seen.some((l) => l.startsWith("Still to pay: $556.00, next payment "))).toBe(true);
    expect(seen.join()).not.toContain("Buyer paid");
  });

  test("naira, a free order and a table charge", async () => {
    const free = await show(<OrderMoneyLinesView buyer colors={colors} money={read({
      ...examples.doorSale, currency: "NGN", items: [{ ...examples.doorSale.items[0], reductionMinor: 6000, amountMinor: 0 }],
      reductions: [{ name: "Guest of the house", code: null, amountMinor: 6000 }],
      reductionMinor: 6000, itemsMinor: 0, totalMinor: 0, paidMinor: 0,
    })} />);
    expect(free).toEqual(["3 × Door: Free, full price ₦60.00", "Full price: ₦60.00", "Guest of the house: −₦60.00", "Total: Free"]);
  });

  test("a tip and a table charge show on their own lines", async () => {
    const till = await show(<OrderMoneyLinesView buyer={false} colors={colors} money={read(examples.tillCheck)} />);
    expect(till).toContain("Tip: $3.00");
    expect(till).toContain("1 × Table 4, 2 hours: $60.00");
    expect(till).toContain("Service charge: $4.84");
  });

  test("nothing is shortened: no line limits on any text", async () => {
    await show(<OrderMoneyLinesView buyer colors={colors} money={read(examples.ticket)} />);
    expect(tree!.root.findAll((n) => n.props.numberOfLines !== undefined)).toHaveLength(0);
  });
});

// FAILS ON REVERT: let a name and its amount share a line at a large text size,
// or let either grow until it breaks inside: "Ful / l", "$24.0 / 0".
describe("#5022 large text", () => {
  const at = (width: number, fontScale: number): void => {
    jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height: 667, fontScale, scale: 3 });
  };
  const long = read({
    ...examples.doorSale, currency: "NGN",
    items: [{ ...examples.doorSale.items[0], name: "Complimentary refreshments", listMinor: 123456700, reductionMinor: 0, amountMinor: 123456700 }],
    reductions: [], reductionMinor: 0, listMinor: 123456700, itemsMinor: 123456700, totalMinor: 123456700, paidMinor: 123456700,
  });
  const screens: [string, (money: OrderMoneyLines) => React.ReactElement, string][] = [
    ["Host and buyer web", (money: OrderMoneyLines) => <OrderMoneyLinesView money={money} buyer={false} colors={colors} />, "order-money-lines"],
    ["Explorer and stays", (money: OrderMoneyLines) => (
      <OrderMoneyReceipt money={money} colors={colors} formatAmount={(minor, currency) => `${currency === "NGN" ? "₦" : "$"}${(minor / 100).toFixed(2)}`} />
    ), "order-money-receipt"],
  ];

  test.each(screens)("%s: the amount goes on its own line, and neither ever breaks inside", async (_who, node, id) => {
    for (const money of [read(examples.ticket), read(examples.paymentPlan), long]) {
      for (const width of [375, 402]) {
        for (const fontScale of [1, 1.118, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571]) {
          at(width, fontScale);
          await show(node(money));
          const rows = tree!.root.findAll((n) => typeof (n as any).type === "string" && String(n.props.testID ?? "").startsWith(`${id}-`));
          expect(rows.length).toBeGreaterThan(0);
          for (const row of rows) {
            const apart = (StyleSheet.flatten(row.props.style as never) as { flexDirection?: string }).flexDirection === "column";
            if (fontScale >= 1.5) expect(apart).toBe(true);
            for (const words of (row as any).findAll((n: any) => n.type === "Text")) {
              const size = (StyleSheet.flatten(words.props.style) as { fontSize: number }).fontSize;
              const drawn = size * Math.min(fontScale, words.props.maxFontSizeMultiplier);
              // Narrower than the real letters, so this can't pass by being generous.
              for (const word of words.children.join("").split(/[\s-]/)) {
                expect(word.length * 0.5 * drawn).toBeLessThanOrEqual(width - 64);
              }
            }
          }
          await TestRenderer.act(() => tree?.unmount());
          tree = null;
        }
      }
    }
  });

  test("they share a line while both fit whole, and part when the longest word would not", () => {
    const fit = (label: string, width: number, fontScale = 1) => orderMoneyRowFit({ label, value: "$24.00", size: 14, width, fontScale });
    expect(fit("Full price", 311).apart).toBe(false);
    expect(fit("Full price", 311, 1.353).apart).toBe(false);
    expect(fit("Full price", 311, 1.786).apart).toBe(true);
    expect(fit("Complimentary", 160).apart).toBe(true);
  });

  // FAILS ON REVERT: count "US$" and bold digits as narrow as small letters.
  test("an amount with its currency in letters never grows wider than the row", () => {
    // How wide the phone's heaviest letters draw, as a share of their size.
    const widths: Record<string, number> = { U: 0.75, S: 0.69, C: 0.75, A: 0.76, $: 0.68, "−": 0.68, ".": 0.32, ",": 0.32 };
    for (const value of ["US$36.00", "−US$4.00", "CA$1,250.00", "US$8,888.88"]) {
      const drawn = [...value].reduce((sum, letter) => sum + (widths[letter] ?? 0.68), 0) * 17;
      const { valueGrowth } = orderMoneyRowFit({ label: "You paid", value, size: 17, width: 259, fontScale: 3.571 });
      expect(drawn * Math.min(3.571, valueGrowth)).toBeLessThanOrEqual(259);
    }
  });
});

describe("#5022 host screens", () => {
  const host = (): React.ReactElement => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0, gcTime: 0 } } })}>
      <HostOrderMoney kind="ticket" id={examples.ticket.id} version="1" useMoney={useOrderMoney}>
        <Text accessibilityLabel="earlier display">earlier</Text>
      </HostOrderMoney>
    </QueryClientProvider>
  );

  test("shows the server's lines in place of the earlier ones", async () => {
    mockRpc.mockResolvedValue({ data: { [examples.ticket.id]: examples.ticket }, error: null });
    const seen = await show(host());
    expect(seen).toContain("Buyer paid: $92.69");
    expect(seen).not.toContain("earlier display");
  });

  test.each([
    ["the function is missing", { data: null, error: { message: "Could not find the function" } }],
    ["the order isn't in the answer", { data: {}, error: null }],
    ["the lines don't add up", { data: { [examples.ticket.id]: { ...examples.ticket, totalMinor: 1 } }, error: null }],
  ])("keeps the earlier display when %s", async (_name, answer) => {
    mockRpc.mockResolvedValue(answer);
    expect(await show(host())).toEqual(["earlier display"]);
    expect(console.warn).toHaveBeenCalled();
  });

  // FAILS ON REVERT: drop the log, or swallow the failure and show an order with no money.
  test.each([
    ["the server refuses", () => Promise.resolve({ data: null, error: { message: "no access" } }), "no access"],
    ["there is no connection", () => Promise.reject(new Error("Failed to fetch")), "Failed to fetch"],
    ["the answer can't be read", () => Promise.resolve({ data: [], error: null }), "order_money_unreadable"],
  ])("a failure is logged with its reason and the earlier display stays: %s", async (_name, answer, reason) => {
    mockRpc.mockImplementation(answer);
    expect(await show(host())).toEqual(["earlier display"]);
    expect(console.warn).toHaveBeenCalledWith(
      "[order-money] money lines not available, showing the older display",
      expect.objectContaining({ message: reason }),
    );
    await expect(fetchOrderMoney("ticket", ["a"], false)).rejects.toThrow(reason);
  });

  test("a list asks once for up to 200 orders, never once per order", async () => {
    mockRpc.mockResolvedValue({ data: {}, error: null });
    const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
    await fetchOrderMoney("ticket", [...ids, ...ids], false);
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc.mock.calls[0]).toEqual(["biz_order_money_lines", {
      p_kind: "ticket", p_ids: ids.slice(0, 200), p_with_items: false,
    }]);
  });
});
