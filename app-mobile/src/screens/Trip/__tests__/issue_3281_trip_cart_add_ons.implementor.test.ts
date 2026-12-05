/**
 * issue #3281 — Explorer's trip cart dropped the add-on picked on the trip page.
 *
 * Live check (5 Dec, Explorer OTA 27555359, Lantern Room test trip): Standard ×1
 * + Beach transfer ×1 on the page read "Total $5", but Reserve opened a cart
 * with no add-ons and "Subtotal $0.00". The cart's tickets (ticket_types) carry
 * no add-ons and the screen passed no `extrasTickets`.
 * FAILS-ON-REVERT: drop the helper's fill (C-1) or the screen's
 * `extrasTickets={cartExtrasTickets}` wiring (C-2).
 */
import { readFileSync } from "fs";
import { join } from "path";

import { ticketsWithTripAddOns } from "../tripCartAddOns";

const transfer = [{ id: "transfer", name: "Beach transfer (test)", priceCents: 500 }];

describe("#3281 Explorer trip cart keeps page add-ons", () => {
  test("C-1 each package's add-ons reach the cart's ticket by ticket type id", () => {
    const tickets = [{ id: "standard" }, { id: "vip" }];
    const tiers = [
      { ticketTypeId: "standard", buyerExtras: transfer },
      { ticketTypeId: "vip" },
    ];
    expect(ticketsWithTripAddOns(tickets, tiers)).toEqual([
      { id: "standard", buyerExtras: transfer },
      { id: "vip" },
    ]);
    // A ticket that already carries add-ons keeps its own.
    const own = [{ id: "dinner" }];
    expect(
      ticketsWithTripAddOns([{ id: "standard", buyerExtras: own }], tiers),
    ).toEqual([{ id: "standard", buyerExtras: own }]);
    // Nothing to add, or nothing loaded yet: the cart's own tickets stand.
    expect(ticketsWithTripAddOns(tickets, [{ ticketTypeId: "standard" }])).toBeUndefined();
    expect(ticketsWithTripAddOns(undefined, tiers)).toBeUndefined();
  });

  test("C-2 the trip screen hands the cart its add-ons", () => {
    const src = readFileSync(join(__dirname, "../ConsumerTripDetailScreen.tsx"), "utf8");
    expect(src).toMatch(
      /ticketsWithTripAddOns\(ticketsQuery\.data, offeringData\.tiers\)/,
    );
    expect(src).toMatch(/extrasTickets=\{cartExtrasTickets\}/);
  });
});
