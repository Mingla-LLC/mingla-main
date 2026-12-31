// MINGLA-INVARIANT: I-5022-ARMED-FOR-ONE | issue #5022 | An armed Cancel or No-show, a typed decline reason and an open sold-out confirm belong to one order or booking; no other one opened in the same sheet can receive them.
/**
 * The detail sheets stay mounted while the row they show changes, so state kept
 * without its owner let a first tap on one order cancel the next one.
 * FAILS ON REVERT: hold any of these in a plain useState.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

// Everything handed to the sheet, so a single armed frame is caught too.
const mockFooters: React.ReactNode[] = [];
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: "ConfirmDialog" }));
jest.mock("../../../services/tillStaffSession", () => ({ useTillStaffSession: (): null => null }));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../../services/venueStockService", () => ({ StockError: Error, resolveSoldOut: jest.fn(), fetchOrderSoldOut: jest.fn() }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useQuery: () => ({
    data: {
      canRefund: true, canSwapEven: true, swapOptions: [],
      lines: [{ orderItemId: "l1", menuItemId: "m1", name: "Soup", quantity: 1, lineTotalMinor: 5000, resolution: null, refundedMinor: null }],
    },
    isPending: false, isError: false,
  }),
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (p: { children?: React.ReactNode }) => {
    mockFooters.push(p.children);
    return p.children;
  },
}));
jest.mock("../../ui/SheetScrollLayout", () => ({
  ScrollRevealContext: jest.requireActual<typeof import("react")>("react").createContext(null),
  SheetScrollLayout: (p: { children?: React.ReactNode; footer?: React.ReactNode }) => {
    mockFooters.push(p.children, p.footer);
    return [p.children, p.footer];
  },
}));

/* eslint-disable import/first */
import type { Reservation } from "../../../types/venueReservation";
import { ReservationDetailSheet } from "../ReservationDetailSheet";
import { VenueOrderDetailSheet } from "../VenueOrderDetailSheet";
import type { VenueOrder } from "../venueOrderViews";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; children: (Node | string)[]; findAll(p: (n: Node) => boolean): Node[] }
interface Tree { root: Node; update(el: React.ReactElement): void; unmount(): void }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): Tree; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: Tree | null = null;
afterEach(() => {
  TestRenderer.act(() => tree?.unmount());
  tree = null;
});
const draw = (el: React.ReactElement): void => TestRenderer.act(() => {
  if (tree) tree.update(el);
  else tree = TestRenderer.create(el);
});
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
const armed = (): boolean => textOf(tree!.root).includes("Tap again to confirm");
const at = (id: string, prop: string): Node | undefined => tree!.root.findAll((n) => n.props.testID === id && n.props[prop] !== undefined)[0];
const press = (id: string): void => TestRenderer.act(() => (at(id, "onPress")!.props.onPress as () => void)());

const hasArmedButton = (node: React.ReactNode): boolean => React.Children.toArray(node).some((child) => {
  if (!React.isValidElement<{ armed?: boolean; children?: React.ReactNode }>(child)) return false;
  return child.props.armed === true || hasArmedButton(child.props.children);
});

const onAction = jest.fn();
const onRefundDecision = jest.fn();
afterEach(() => { onAction.mockClear(); onRefundDecision.mockClear(); });

const order = (id: string, change: Record<string, unknown> = {}): VenueOrder => ({
  id, venueId: "v1", fulfillmentStatus: "placed", paymentStatus: "paid", acknowledgedAt: null, currency: "NGN",
  totalCents: 500000, tipCents: 0, soldOutAfterPayment: false,
  lines: [{ id: "l1", quantity: 1, itemName: "Jollof", modifiers: [], notes: null }],
  ...change,
} as unknown as VenueOrder);
const booking = (id: string, change: Record<string, unknown> = {}): Reservation => ({
  id, status: "confirmed", reservedFor: "2026-08-27T13:00:00.000Z", partySize: 2, guestName: "Ada", guestNotes: null,
  guestPhoneE164: null, refund: null, feeCents: null, feeCurrency: null, paymentStatus: "none", tags: [], ...change,
} as unknown as Reservation);
const showOrder = (row: VenueOrder | null, visible = row !== null): void => draw(
  <VenueOrderDetailSheet visible={visible} onClose={jest.fn()} order={row} venueName="Lantern Room" onAction={onAction}
    onRefundDecision={onRefundDecision} acting={false} canDecideMoney />,
);
const showBooking = (row: Reservation | null, visible = row !== null): void => draw(
  <ReservationDetailSheet visible={visible} onClose={jest.fn()} reservation={row} tableNames={[]} timeZone="Africa/Lagos"
    onAction={onAction} acting={false} />,
);

describe.each([
  { what: "order", show: showOrder as (row: unknown, visible?: boolean) => void, row: order as (id: string, change?: Record<string, unknown>) => { id: string }, cancel: "venue-order-action-cancel", status: "fulfillmentStatus", open: "placed", done: "cancelled" },
  { what: "booking", show: showBooking as (row: unknown, visible?: boolean) => void, row: booking as (id: string, change?: Record<string, unknown>) => { id: string }, cancel: "reservation-action-cancel", status: "status", open: "confirmed", done: "cancelled_by_venue" },
])("#5022 an armed Cancel belongs to one $what", ({ show, row, cancel, status, open, done }) => {
  const arm = (): void => {
    show(row("A"));
    press(cancel);
    expect(armed()).toBe(true);
    expect(onAction).not.toHaveBeenCalled();
  };
  const oneTapOnlyArms = (): void => {
    expect(armed()).toBe(false);
    press(cancel);
    expect(onAction).not.toHaveBeenCalled();
    expect(armed()).toBe(true);
  };

  test("A armed, closed, B opened: B is not armed and one tap does not cancel it", () => {
    arm();
    show(null);
    show(row("B"));
    oneTapOnlyArms();
    press(cancel);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect((onAction.mock.calls[0] as [{ id: string }, string])[0].id).toBe("B");
  });

  test("A armed, the sheet switched straight to B: B is not armed", () => {
    arm();
    expect(mockFooters.some(hasArmedButton)).toBe(true);
    mockFooters.length = 0;
    show(row("B"));
    // Not even for the first frame.
    expect(mockFooters.length).toBeGreaterThan(0);
    expect(mockFooters.some(hasArmedButton)).toBe(false);
    oneTapOnlyArms();
  });

  test("A armed, B shown and back to A: A is not armed", () => {
    arm();
    show(row("B"));
    show(row("A"));
    oneTapOnlyArms();
  });

  test.each([["its row gone", null], ["its row kept", "A"]])("A armed, closed with %s, A reopened: not armed", (_how, kept) => {
    arm();
    show(kept === null ? null : row(kept), false);
    show(row("A"));
    oneTapOnlyArms();
  });

  test("a live refresh of A keeps it armed, and the second tap cancels A", () => {
    arm();
    show(row("A"));
    expect(armed()).toBe(true);
    press(cancel);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect((onAction.mock.calls[0] as [{ id: string }, string])).toEqual([expect.objectContaining({ id: "A" }), "cancel"]);
  });

  test("Cancel is no longer offered, then offered again: not armed", () => {
    arm();
    show(row("A", { [status]: done }));
    expect(at(cancel, "onPress")).toBeUndefined();
    show(row("A", { [status]: open }));
    oneTapOnlyArms();
  });
});

describe("#5022 the order sheet's other answers belong to one order", () => {
  const asked = { refundRequestedAt: "2026-12-24T10:00:00.000Z", refundDecision: null };
  const note = (): unknown => at("venue-order-refund-note", "onChangeText")!.props.value;
  const type = (words: string): void => TestRenderer.act(() =>
    (at("venue-order-refund-note", "onChangeText")!.props.onChangeText as (v: string) => void)(words));

  test.each([["straight", false], ["closed first", true]])("a decline reason typed for A is not B's (%s)", (_how, close) => {
    showOrder(order("A", asked));
    type("Already eaten");
    if (close) showOrder(null);
    showOrder(order("B", asked));
    expect(note()).toBe("");
    expect(at("venue-order-refund-decline", "disabled")!.props.disabled).toBe(true);
    press("venue-order-refund-approve");
    expect(onRefundDecision).toHaveBeenCalledWith(expect.objectContaining({ id: "B" }), "approved", null);
  });

  test("a live refresh of A keeps the typed reason; reopening A starts empty", () => {
    showOrder(order("A", asked));
    type("Already eaten");
    showOrder(order("A", asked));
    expect(note()).toBe("Already eaten");
    showOrder(null);
    showOrder(order("A", asked));
    expect(note()).toBe("");
  });

  test("a sold-out refund being confirmed on A is not open on B", () => {
    const dialogs = (): Node[] => tree!.root.findAll((n) => n.type === "ConfirmDialog" && n.props.visible === true);
    showOrder(order("A", { soldOutAfterPayment: true }));
    press("order-sold-out-refund-l1");
    expect(dialogs()).toHaveLength(1);
    showOrder(order("A", { soldOutAfterPayment: true }));
    expect(dialogs()).toHaveLength(1);
    showOrder(order("B", { soldOutAfterPayment: true }));
    expect(dialogs()).toHaveLength(0);
  });
});
