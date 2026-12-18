/**
 * #4928 — Home > Recent parses the server's `metrics` tolerantly: a missing or
 * bad value becomes null (no metric line), a good one keeps its figures.
 */
jest.mock("../supabase", () => ({ supabase: { rpc: jest.fn() } }));

import { parseBusinessRecentMetrics as parse } from "../businessRecentService";

describe("#4928 parseBusinessRecentMetrics", () => {
  test("event keeps every figure", () => {
    expect(
      parse("event", { soldCount: 6, guestListCount: 5, capacity: 690, revenueCents: 100, currency: "NGN" }),
    ).toEqual({ kind: "event", soldCount: 6, guestListCount: 5, capacity: 690, revenueCents: 100, currency: "NGN" });
  });
  test("event: zero or missing capacity is unlimited; missing guest list is 0", () => {
    expect(parse("event", { soldCount: 1, capacity: 0, revenueCents: 0, currency: "USD" })).toMatchObject({ capacity: null, guestListCount: 0 });
  });
  test("rsvp, experience and trip", () => {
    expect(parse("rsvp", { goingCount: 4, rsvpCapacity: 40 })).toEqual({ kind: "rsvp", goingCount: 4, rsvpCapacity: 40 });
    expect(parse("experience", { spotsSold: 3, revenueCents: 5, currency: "NGN" })).toEqual({ kind: "experience", spotsSold: 3, revenueCents: 5, currency: "NGN" });
    expect(parse("trip", { ticketsSoldCount: 2, revenueCents: 0, currency: null })).toEqual({ kind: "trip", ticketsSoldCount: 2, revenueCents: 0, currency: null });
  });
  test("missing, null, wrong-typed and negative values become null", () => {
    expect(parse("event", undefined)).toBeNull();
    expect(parse("event", null)).toBeNull();
    expect(parse("event", "x")).toBeNull();
    expect(parse("event", [])).toBeNull();
    expect(parse("event", { soldCount: "6", revenueCents: 1 })).toBeNull();
    expect(parse("event", { soldCount: -1, revenueCents: 1 })).toBeNull();
    expect(parse("rsvp", { goingCount: NaN })).toBeNull();
    expect(parse("venue", { soldCount: 1 })).toBeNull();
  });
});
