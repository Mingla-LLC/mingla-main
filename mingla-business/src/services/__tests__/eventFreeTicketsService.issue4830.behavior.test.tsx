/**
 * Issue #4830 pass 3: the Host shows the server's free-ticket reads.
 *   G1 Guests: the "Free" / "Free · outside capacity" tag, per order and per
 *      roster guest; the CSV gains Free and Outside capacity after Net currency
 *      (blank while the read has not loaded, never a guessed 0).
 *   G2 Refund rows: Cancelled, Already scanned (Kept) and Kept straight from
 *      issue_4830_refund_free_preview.
 *   G3 Sales: the ticket row says "12 of 50 free tickets given".
 *   G4 Order detail: " · Outside capacity" on a free line outside capacity.
 *   G5 The reads call the #4830 RPCs and parse their rows.
 * FAILS-ON-REVERT: the outside-capacity branch of guestFreeTag -> G1; the CSV
 * free cells -> G1; the row's given line -> G3; the suffix helper -> G4.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRpc = jest.fn<(name: string, args: unknown) => Promise<{ data: unknown; error: null }>>();
jest.mock("../supabase", () => ({
  supabase: { rpc: (name: string, args: unknown) => mockRpc(name, args) },
}));

// eslint-disable-next-line import/first
import {
  fetchEventFreeTickets,
  fetchEventOfferUsage,
  fetchRefundFreePreview,
  freeGivenLine,
  guestFreeTag,
  guestFreeTagForOrders,
  orderFreeLineCapacitySuffix,
  refundFreeRows,
  type OrderFreeTickets,
} from "../eventFreeTicketsService";
// eslint-disable-next-line import/first
import { serializeGuestsToCsv, type ExportGuestRow } from "../../utils/guestCsvExport";
// eslint-disable-next-line import/first
import { splitCsvRecords } from "../../utils/guestCsvDayOrder";
// eslint-disable-next-line import/first
import { EventDetailTicketTypeRow } from "../../components/event/EventDetailTicketTypeRow";

const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => {
    root: { findAll: (p: (n: { type: unknown; props: Record<string, unknown>; children: unknown[] }) => boolean) => Array<{ children: unknown[] }> };
    unmount: () => void;
  };
  act: (callback: () => void) => void;
};

const entry = (freeQty: number, outsideCapacityQty: number): OrderFreeTickets => ({
  freeQty,
  outsideCapacityQty,
  byLine: new Map([["free-line", { freeQty, outsideCapacityQty }]]),
});

beforeEach(() => {
  mockRpc.mockReset();
});

describe("#4830 Host free-ticket reads", () => {
  test("G1 Guests tag reads the server's counts", () => {
    expect(guestFreeTag(undefined)).toBeNull();
    expect(guestFreeTag(entry(0, 0))).toBeNull();
    expect(guestFreeTag(entry(1, 0))).toBe("Free");
    expect(guestFreeTag(entry(1, 1))).toBe("Free · outside capacity");
    const byOrder = new Map([
      ["o1", entry(1, 0)],
      ["o2", entry(1, 1)],
    ]);
    expect(guestFreeTagForOrders(byOrder, ["o1"])).toBe("Free");
    expect(guestFreeTagForOrders(byOrder, ["o1", "o2"])).toBe("Free · outside capacity");
    expect(guestFreeTagForOrders(byOrder, ["o3"])).toBeNull();
    expect(guestFreeTagForOrders(undefined, ["o1"])).toBeNull();
  });

  test("G1 the CSV has Free and Outside capacity after the money, Day still last", () => {
    const row = {
      kind: "order",
      id: "ord-1",
      sortKey: "a",
      order: {
        id: "ord-1",
        status: "paid",
        source: "online",
        paymentMethod: "card",
        paidAt: "2026-11-14T10:00:00Z",
        currency: "GBP",
        totalGbpAtPurchase: 10,
        refundedAmountGbp: 0,
        buyer: { name: "Ada", email: "ada@example.test", phone: "" },
        lines: [{ ticketNameAtPurchase: "Standard", quantity: 2 }],
        viaLinkLabel: null,
        bookedStartAt: null,
        ticketDays: [],
      },
    } as unknown as ExportGuestRow;
    const loaded = splitCsvRecords(
      serializeGuestsToCsv([row], undefined, new Map(), () => "", new Map([["ord-1", entry(1, 1)]])),
    );
    const header = (loaded[0] ?? "").split(",");
    expect(header.slice(16, 19)).toEqual(["Net currency", "Free", "Outside capacity"]);
    expect(header[header.length - 1]).toBe("Day");
    const cells = (loaded[1] ?? "").split(",");
    expect(cells.length).toBe(header.length);
    expect(cells[header.indexOf("Free")]).toBe("1");
    expect(cells[header.indexOf("Outside capacity")]).toBe("1");
    const none = splitCsvRecords(serializeGuestsToCsv([row], undefined, new Map(), () => "", new Map()));
    expect((none[1] ?? "").split(",")[header.indexOf("Free")]).toBe("0");
    const notLoaded = splitCsvRecords(serializeGuestsToCsv([row]));
    expect((notLoaded[1] ?? "").split(",")[header.indexOf("Free")]).toBe("");
  });

  test("G2 refund rows come straight from the server's outcome", () => {
    expect(
      refundFreeRows({ orderLineItemId: "f", quantity: 2, kept: 1, cancelled: 1, scannedKept: 0 }),
    ).toEqual([
      { outcome: "cancelled", quantity: 1 },
      { outcome: "kept", quantity: 1 },
    ]);
    expect(
      refundFreeRows({ orderLineItemId: "f", quantity: 1, kept: 1, cancelled: 0, scannedKept: 1 }),
    ).toEqual([{ outcome: "scanned", quantity: 1 }]);
  });

  test("G3 the ticket row says how many free tickets the offer gave", () => {
    expect(freeGivenLine({ discountId: "d", offerName: "Buy 2, get 1 free", freeGiven: 12, freeTotalCap: 50 })).toBe(
      "12 of 50 free tickets given",
    );
    expect(freeGivenLine({ discountId: "d", offerName: "x", freeGiven: 12, freeTotalCap: null })).toBe(
      "12 free tickets given",
    );
    expect(freeGivenLine({ discountId: "d", offerName: "x", freeGiven: 0, freeTotalCap: null })).toBeNull();
    let tree: ReturnType<typeof renderer.create> | undefined;
    renderer.act(() => {
      tree = renderer.create(
        <EventDetailTicketTypeRow
          ticket={{ id: "t1", name: "Standard", isFree: false, priceGbp: 10, currency: "GBP", capacity: 500, isUnlimited: false } as never}
          soldCount={36}
          offerUsage={{ discountId: "d", offerName: "Buy 2, get 1 free", freeGiven: 12, freeTotalCap: 50 }}
        />,
      );
    });
    const texts = (tree as ReturnType<typeof renderer.create>).root
      .findAll((n) => n.type === "Text")
      .map((n) => n.children.join(""));
    expect(texts).toContain("12 of 50 free tickets given");
    renderer.act(() => tree?.unmount());
  });

  test("G4 order detail marks a free line outside capacity", () => {
    expect(orderFreeLineCapacitySuffix(entry(1, 1), "free-line")).toBe(" · Outside capacity");
    expect(orderFreeLineCapacitySuffix(entry(1, 0), "free-line")).toBe("");
    expect(orderFreeLineCapacitySuffix(entry(1, 1), "other-line")).toBe("");
    expect(orderFreeLineCapacitySuffix(undefined, "free-line")).toBe("");
  });

  test("G5 the reads call the #4830 RPCs and parse their rows", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        { order_id: "o1", order_line_item_id: "f1", free_qty: 1, outside_capacity_qty: 1 },
        { order_id: "o1", order_line_item_id: "f2", free_qty: 2, outside_capacity_qty: 0 },
      ],
      error: null,
    });
    const free = await fetchEventFreeTickets("e1");
    expect(mockRpc).toHaveBeenLastCalledWith("issue_4830_event_free_tickets", { p_event_id: "e1" });
    expect(free.get("o1")?.freeQty).toBe(3);
    expect(free.get("o1")?.outsideCapacityQty).toBe(1);

    mockRpc.mockResolvedValueOnce({
      data: [
        { ticket_type_id: "t1", discount_id: "new", offer_name: "Buy 2, get 1 free", free_given: 12, free_total_cap: 50 },
        { ticket_type_id: "t1", discount_id: "old", offer_name: "Old", free_given: 3, free_total_cap: null },
      ],
      error: null,
    });
    const usage = await fetchEventOfferUsage("e1");
    expect(mockRpc).toHaveBeenLastCalledWith("issue_4830_event_offer_usage", { p_event_id: "e1" });
    expect(usage.get("t1")).toEqual({ discountId: "new", offerName: "Buy 2, get 1 free", freeGiven: 12, freeTotalCap: 50 });

    mockRpc.mockResolvedValueOnce({
      data: { free_lines: [{ order_line_item_id: "f1", quantity: 1, kept: 0, cancelled: 1, scanned_kept: 0 }] },
      error: null,
    });
    const preview = await fetchRefundFreePreview("o1", [{ orderLineItemId: "p1", quantity: 1 }]);
    expect(mockRpc).toHaveBeenLastCalledWith("issue_4830_refund_free_preview", {
      p_order_id: "o1",
      p_lines: [{ order_line_item_id: "p1", quantity: 1 }],
    });
    expect(preview).toEqual([{ orderLineItemId: "f1", quantity: 1, kept: 0, cancelled: 1, scannedKept: 0 }]);
  });
});
