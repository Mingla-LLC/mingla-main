/**
 * #3729 — a group booking holds EVERY one of its tables in the Tables view.
 */
import { describe, expect, test } from "@jest/globals";

import type { Reservation, VenueTable } from "../../../types/venueReservation";
import { tableSlotsAt } from "../reservationTableSlots";

const table = (id: string): VenueTable => ({
  id,
  brandId: "b",
  placePoolId: null,
  name: id,
  capacity: 4,
  minParty: null,
  maxParty: null,
  zone: "indoor",
  seatingType: null,
  combinable: true,
  accessible: false,
  isActive: true,
  reservationPolicy: "reservable",
  sortOrder: 0,
  notes: null,
});

const group: Reservation = {
  id: "g",
  brandId: "b",
  placePoolId: null,
  tableId: "m1",
  joinedTableIds: ["m2", "t1"],
  reservedFor: "2026-11-13T19:00:00.000Z",
  partySize: 8,
  status: "confirmed",
  source: "mingla",
  createdVia: "consumer",
  guestName: "Group",
  guestPhoneE164: null,
  guestEmail: null,
  consumerUserId: null,
  occasion: null,
  guestNotes: null,
  tags: [],
  feeCents: null,
  feeCurrency: null,
  paymentStatus: "none",
  createdAt: "2026-11-01T00:00:00.000Z",
};

describe("#3729 Tables view holds every table of a group booking", () => {
  test("main and joined tables are all booked; an unrelated table stays free", () => {
    const zones = tableSlotsAt({
      tables: ["m1", "m2", "t1", "x9"].map(table),
      reservations: [group],
      dayKey: "2026-11-13",
      minuteOfDay: 19 * 60,
      timeZone: "UTC",
    });
    const state = Object.fromEntries(
      zones.flatMap((z) => z.slots).map((s) => [s.table.id, s.state]),
    );
    expect(state).toEqual({ m1: "booked", m2: "booked", t1: "booked", x9: "free" });
  });
});
