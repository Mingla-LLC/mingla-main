/**
 * issue #3281 (one-day-left events) rework, P3s on buyer web and Host:
 *   - a multi-date event with one live day reads like a one-day event on the
 *     public page: just the date, no "1 date · first …" subline;
 *   - Review changes names the date mode in words ("Several dates" → "One
 *     date"), never the raw multi_date / single.
 */
import { describe, expect, test } from "@jest/globals";

import { computeRichFieldDiffs, liveEventToEditableDraft } from "../liveEventAdapter";
import { resolvePublicEventDateDisplay } from "../eventDateDisplay";
import type { LiveEvent } from "../../store/liveEventStore";

const ticket = () => ({
  id: "ticket-1",
  name: "General",
  priceGbp: null,
  capacity: null,
  isFree: true,
  isUnlimited: true,
  visibility: "public" as const,
  displayOrder: 0,
  approvalRequired: false,
  passwordProtected: false,
  password: null,
  passwordConfigured: false,
  waitlistEnabled: false,
  minPurchaseQty: 1,
  maxPurchaseQty: null,
  allowTransfers: true,
  description: null,
  saleStartAt: null,
  saleEndAt: null,
  availableAt: "online" as const,
});

const liveEvent = (patch: Partial<LiveEvent> = {}): LiveEvent => ({
  id: "event-1",
  serverEventId: "server-event-1",
  brandId: "brand-1",
  brandSlug: "brand",
  eventSlug: "event",
  status: "scheduled",
  publishedAt: "2026-05-11T12:00:00.000Z",
  cancelledAt: null,
  endedAt: null,
  name: "Supper Club",
  description: "Dinner and music.",
  format: "in_person",
  category: "food",
  whenMode: "single",
  date: "2026-06-01",
  doorsOpen: "18:00",
  endsAt: "22:00",
  timezone: "Europe/London",
  recurrenceRule: null,
  multiDates: null,
  venueName: "Main Hall",
  address: "1 High Street",
  onlineUrl: null,
  hideAddressUntilTicket: true,
  coverHue: 25,
  coverMediaUrl: "https://media.giphy.com/old.gif",
  coverMediaType: "gif",
  coverMediaProvider: "giphy",
  coverMediaSourceUrl: "https://giphy.com/gifs/old",
  coverMediaCredit: "GIPHY",
  coverMediaCreditUrl: "https://giphy.com",
  coverMediaAlt: "Old cover",
  currency: "GBP",
  tickets: [ticket()],
  visibility: "public",
  requireApproval: false,
  allowTransfers: true,
  hideRemainingCount: false,
  passwordProtected: false,
  privateGuestList: false,
  inPersonPaymentsEnabled: false,
  orders: [],
  createdAt: "2026-05-11T11:00:00.000Z",
  updatedAt: "2026-05-11T12:00:00.000Z",
  ...patch,
});

const occ = (id: string, day: number, cancelled = false) => ({
  id,
  startAt: `2030-12-${day}T20:00:00Z`,
  endAt: `2030-12-${day}T23:00:00Z`,
  timezone: "Africa/Lagos",
  cancelled,
});

describe("#3281 one day left: the page's date block", () => {
  const event = { ...liveEvent({ whenMode: "multi_date", multiDates: null, recurrenceRule: null }) };

  test("one live day: just the date, no subline", () => {
    const shown = resolvePublicEventDateDisplay(event as never, [occ("a", 20, true), occ("b", 21)]);
    expect(shown.dateSubline).toBeNull();
    expect(shown.dateLine).toContain("21 Dec");
  });

  test("two live days keep the summary", () => {
    const shown = resolvePublicEventDateDisplay(event as never, [occ("a", 20), occ("b", 21)]);
    expect(shown.dateSubline).toMatch(/^2 dates · first /);
  });
});

describe("#3281 Review changes names the date mode in words", () => {
  test("multi_date → single reads Several dates → One date", () => {
    const original = liveEvent({ whenMode: "multi_date" });
    const edited = { ...liveEventToEditableDraft(original), whenMode: "single" as const };
    const row = computeRichFieldDiffs(original, edited).find((d) => d.fieldKey === "whenMode");
    expect(row?.oldValue).toBe("Several dates");
    expect(row?.newValue).toBe("One date");
  });
});
