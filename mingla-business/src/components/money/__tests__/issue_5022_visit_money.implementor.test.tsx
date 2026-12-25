/**
 * #5022: a guest's venue booking (`/visit/<groupId>`) shows the server's money
 * lines once, in place of the booking's own rows. FAILS ON REVERT: drop the
 * lines, show both, or show lines whose total is no longer what is due.
 */
import React from "react";
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text } from "react-native";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import { createThemePalette, resolveTheme } from "@mingla/offering-rendering";
import { parseHireBooking } from "@mingla/brand-rendering/venueOffers/hireModel";
import { formatVenueMoney } from "@mingla/brand-rendering/venueMoney";
import { parsePackageBooking } from "@mingla/brand-rendering/venueOffers/packageModel";

const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockInvoke = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (...a: unknown[]) => mockRpc(...a), functions: { invoke: (...a: unknown[]) => mockInvoke(...a) } },
}));
jest.mock("../../ui/Sheet", () => ({ Sheet: (p: { children?: React.ReactNode }) => p.children }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));

import { ReservationDetailSheet } from "../../venue/ReservationDetailSheet";
import { stayStaffPaymentLinkService } from "../../../services/stayStaffPaymentLinkService";
import type { Reservation } from "../../../types/venueReservation";
import { HireFacts } from "../../venue/offers/VisitHireParts";
import { VisitMoney } from "../../venue/offers/VisitMoney";
import { visitReceiptLine } from "../../venue/offers/visitReceiptLine";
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
      <VisitMoney money={lines(15_000_000)} bookingTotalMinor={15_000_000} palette={palette} note="Includes VAT 7.5%: ₦10.00">{older}</VisitMoney>,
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

describe("#5022 the receipt line", () => {
  const line = (paidMinor: number, dueMinor: number): string =>
    visitReceiptLine({ email: "ada@example.com", paidMinor, dueMinor, format: (m) => formatVenueMoney(m, "NGN", 2) });
  test("something still owed says how much was paid", () => {
    expect(line(5_000_000, 10_000_000)).toBe("₦50,000 paid. Receipt sent to ada@example.com");
    expect(line(14_999_900, 100)).not.toMatch(/^Paid/); // even the last naira
  });
  test("fully paid keeps today's words", () => {
    expect(line(15_000_000, 0)).toBe("Paid · receipt sent to ada@example.com");
  });
});

describe("#5022 a stay's payment link", () => {
  const details = { groupId: "g", totalMinor: "15000000", currencyCode: "NGN", lines: [] };
  const view = (moneyLines: unknown) => {
    mockInvoke.mockResolvedValue({ data: { kind: "success", data: { ...details, moneyLines } }, error: null });
    return stayStaffPaymentLinkService.view("tok");
  };
  test("carries the server's lines, checked", async () => {
    expect((await view(lines(15_000_000))).moneyLines).toMatchObject({ totalMinor: 15_000_000 });
  });
  test("an older or broken answer has none, so the page keeps its own rows", async () => {
    expect((await view(undefined)).moneyLines).toBeNull();
    expect((await view({ ...lines(15_000_000), paidMinor: "a lot" })).moneyLines).toBeNull();
  });
});

describe("#5022 a table deposit on the host's reservation", () => {
  const booking = (patch: Partial<Reservation>): Reservation => ({
    id: "res-1", status: "confirmed", paymentStatus: "paid", feeCents: 4_500, feeCurrency: "USD", partySize: 2,
    reservedFor: "2029-06-08T18:00:00Z", guestName: "Ada", guestNotes: null, guestPhoneE164: null, refund: null, ...patch,
  } as Reservation);
  const sheet = (patch: Partial<Reservation> = {}): Promise<string> => show(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
      <ReservationDetailSheet visible onClose={jest.fn()} reservation={booking(patch)} tableNames={[]} timeZone="UTC" onAction={jest.fn()} acting={false} />
    </QueryClientProvider>,
  );
  test("asks by the reservation's own id and shows full price, discount and what was paid", async () => {
    const deposit = lines(4_500, {
      kind: "reservation_deposit", id: "res-1", currency: "USD", listMinor: 5_000, reductionMinor: 500, itemsMinor: 4_500,
      reductions: [{ name: "Harmattan ten", code: "HARMA10", amountMinor: 500 }],
      items: [{ name: "Table deposit", quantity: 1, listMinor: 5_000, reductionMinor: 500, amountMinor: 4_500, addOn: false, free: false }],
    });
    mockRpc.mockResolvedValue({ data: { "res-1": deposit }, error: null });
    const text = await sheet();
    expect(mockRpc).toHaveBeenCalledWith("biz_order_money_lines", { p_kind: "reservation_deposit", p_ids: ["res-1"], p_with_items: true });
    expect(text).toContain("−$5.00");
    expect(text).toContain("Buyer paid $45.00");
  });
  test("no deposit asks nothing and shows nothing", async () => {
    mockRpc.mockReset();
    expect(await sheet({ feeCents: null, paymentStatus: "none" })).not.toContain("$");
    expect(mockRpc).not.toHaveBeenCalled();
  });
  test("no permission leaves the sheet as it was", async () => {
    mockRpc.mockResolvedValue({ data: {}, error: null });
    const text = await sheet();
    expect(text).toContain("Ada");
    expect(text).not.toMatch(/Buyer paid|\$/);
  });
});
