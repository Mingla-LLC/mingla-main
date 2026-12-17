/* eslint-disable import/first */
/**
 * #4931 wave 3 — every new host notice opens the right Host screen (F-5, N2,
 * F-1, F-8), from the deep link and from the type alone.
 *
 * MINGLA-INVARIANT: I-4931-HOST-TYPES-BUSINESS-PREFIXED (Host half) | issue #4931 | every team-facing notice type this wave adds starts with business. and has its own routing case (never the Account fallback)
 *
 * Fails on revert: drop the experience/trip/rsvp heads or the new type cases
 * and these tests go red.
 */
import { describe, expect, test } from "@jest/globals";

jest.mock("../../store/currentBrandStore", () => ({
  useCurrentBrandStore: { getState: () => ({ currentBrandId: "brand-123" }) },
}));
jest.mock("../supabase", () => ({
  supabase: { from: jest.fn(() => ({ update: () => ({ eq: () => ({ select: () => ({ then: (cb: (v: unknown) => void) => cb({ data: [{}], error: null }) }) }) }) })) },
}));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

import {
  parseBusinessDeepLink,
  processBusinessNotification,
  resolveBusinessNavTarget,
} from "../businessNotificationRouting";

const ID = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const VENUE = "33333333-3333-4333-8333-333333333333";
const FALLBACK = "/(tabs)/account";

describe("#4931 parser heads", () => {
  test.each([
    [`mingla-business://experience/${ID}`, `/experience/${ID}`],
    [`mingla-business://trip/${ID}`, `/trip/${ID}`],
    [`mingla-business://rsvp/${ID}`, `/rsvp/${ID}`],
    [`mingla-business://rsvp/${ID}/guests`, `/rsvp/${ID}/guests`],
    [`mingla-business://event/${ID}/guests`, `/event/${ID}/guests`],
    [`mingla-business://venue/${VENUE}/requests`, `/venue/${VENUE}?module=requests`],
    [`mingla-business://messages/${CONV}`, `/messages/${CONV}`],
  ])("%s opens %s", (link, target) => {
    expect(parseBusinessDeepLink(link)).toBe(target);
  });

  test.each([
    "mingla-business://experience/not-a-uuid",
    "mingla-business://trip/",
    "mingla-business://rsvp/../../account/guests",
    "mingla-business://event/x/guests",
  ])("a bad id never becomes a path: %s", (link) => {
    expect(parseBusinessDeepLink(link)).toBeNull();
  });
});

describe("#4931 SC-7: sale notices open the dashboard for the listing's kind", () => {
  const ORDER_TYPES = ["business.order_paid", "business.event_sold_out", "business.low_inventory", "business.refund_processed"];
  const KINDS: Array<[string, string]> = [
    ["event", `/event/${ID}`],
    ["experience", `/experience/${ID}`],
    ["trip", `/trip/${ID}`],
    ["rsvp", `/rsvp/${ID}`],
  ];
  for (const type of ORDER_TYPES) {
    test.each(KINDS)(`${type} by deep link, kind %s`, (kind, target) => {
      const link = kind === "event" ? `mingla-business://event/${ID}` : `mingla-business://${kind}/${ID}`;
      expect(resolveBusinessNavTarget({ type, deepLink: link })).toBe(target);
    });
    test.each(KINDS)(`${type} with no deep link, eventKind %s`, (kind, target) => {
      expect(resolveBusinessNavTarget({ type, eventId: ID, eventKind: kind })).toBe(target);
    });
    test(`${type}: an older push with no kind opens the event screen`, () => {
      expect(resolveBusinessNavTarget({ type, eventId: ID })).toBe(`/event/${ID}`);
    });
    test(`${type}: an unknown kind is treated as an event`, () => {
      expect(resolveBusinessNavTarget({ type, eventId: ID, eventKind: "../x" })).toBe(`/event/${ID}`);
    });
  }
});

describe("#4931 every new type has its own route", () => {
  test.each([
    [{ type: "business.brand_guest_message", conversation_id: CONV }, `/messages/${CONV}`],
    [{ type: "business.brand_guest_message" }, "/messages"],
    [{ type: "business.rsvp_new", event_id: ID }, `/rsvp/${ID}/guests`],
    [{ type: "business.rsvp_approval_requested", event_id: ID }, `/rsvp/${ID}/guests`],
    [{ type: "business.rsvp_cancelled", event_id: ID }, `/rsvp/${ID}/guests`],
    [{ type: "business.free_ticket_claimed", event_id: ID, event_kind: "event" }, `/event/${ID}/guests`],
    [{ type: "business.free_ticket_claimed", event_id: ID, event_kind: "experience" }, `/experience/${ID}`],
    [{ type: "business.free_ticket_claimed", event_id: ID, event_kind: "trip" }, `/trip/${ID}`],
    [{ type: "business.stay_request_received", venue_id: VENUE }, `/venue/${VENUE}?module=requests`],
    [{ type: "business.stay_booking_confirmed", venue_id: VENUE }, `/venue/${VENUE}?module=requests`],
    [{ type: "business.stay_reconciliation_attention", venue_id: VENUE }, `/venue/${VENUE}?module=requests`],
  ])("%j opens %s", (data, target) => {
    expect(resolveBusinessNavTarget(data)).toBe(target);
  });

  test.each([
    { type: "business.rsvp_new", event_id: "nope" },
    { type: "business.free_ticket_claimed", event_id: "nope" },
    { type: "business.stay_request_received", venue_id: "nope" },
    { type: "business.brand_guest_message", conversation_id: "../x" },
  ])("a bad id falls back safely: %j", (data) => {
    const target = resolveBusinessNavTarget(data);
    expect([FALLBACK, "/messages"]).toContain(target);
  });

  test("the deep link wins over the type when both are present", () => {
    expect(resolveBusinessNavTarget({
      type: "business.free_ticket_claimed", deepLink: `mingla-business://event/${ID}/guests`, event_id: ID, event_kind: "trip",
    })).toBe(`/event/${ID}/guests`);
  });

  test("a tap from a cold start is held until startup settles, then routes", () => {
    const held: string[] = [];
    const push = jest.fn();
    processBusinessNotification(
      { type: "business.rsvp_new", deepLink: `mingla-business://rsvp/${ID}/guests` },
      { router: { push }, isAuthenticated: true, stashDeferred: jest.fn(), navigationStartupSettled: false, holdLaunchTarget: (t) => held.push(t) },
    );
    expect(held).toEqual([`/rsvp/${ID}/guests`]);
    expect(push).not.toHaveBeenCalled();
    processBusinessNotification(
      { type: "business.rsvp_new", deepLink: `mingla-business://rsvp/${ID}/guests` },
      { router: { push }, isAuthenticated: true, stashDeferred: jest.fn(), navigationStartupSettled: true, holdLaunchTarget: jest.fn() },
    );
    expect(push).toHaveBeenCalledWith(`/rsvp/${ID}/guests`);
  });
});
