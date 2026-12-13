/**
 * issue #3281 (bundle 2) — ticket holders as the server counts them when a
 * When save drops a date: paid or part-refunded orders, guest-list (comp)
 * orders included but counted apart (buyers get "Refund all & change?", the
 * guest list is refused by the server until cancelled).
 */
import { describe, expect, test } from "@jest/globals";

import type { OrderRecord } from "../../store/orderStore";
import { ticketHoldersForDateChange } from "../eventOrdersAggregates";

const order = (status: OrderRecord["status"], source?: string): OrderRecord =>
  ({ id: `${status}-${source ?? "x"}`, status, ...(source ? { source } : {}) }) as unknown as OrderRecord;

describe("#3281 ticketHoldersForDateChange", () => {
  test("paid and part-refunded orders hold tickets; refunded and cancelled ones do not", () => {
    expect(
      ticketHoldersForDateChange([
        order("paid"),
        order("refunded_partial"),
        order("refunded_full"),
        order("cancelled"),
      ]),
    ).toEqual({ buyers: 2, guestList: 0 });
  });

  test("guest-list orders count apart from buyers", () => {
    expect(
      ticketHoldersForDateChange([order("paid", "comp"), order("paid", "comp"), order("paid", "online")]),
    ).toEqual({ buyers: 1, guestList: 2 });
    expect(ticketHoldersForDateChange([order("cancelled", "comp")])).toEqual({ buyers: 0, guestList: 0 });
  });

  test("no orders: nobody", () => {
    expect(ticketHoldersForDateChange([])).toEqual({ buyers: 0, guestList: 0 });
  });
});
