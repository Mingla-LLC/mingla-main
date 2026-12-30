// MINGLA-INVARIANT: I-4508-TICKET-MAPS-EXACT-PLACE | issue #4508 | Open in Maps on an RSVP ticket targets the host's exact pin and the street address, never the combined "place name · address" text, and shows only when the server sent the place (approved, in person) and the event is still on.
/**
 * #4508 — Open in Maps on an approved RSVP's ticket.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON REVERT: send the combined address text or no pin to Maps, show the
 * button while approval is pending or once the event is cancelled, make the
 * address plain text again while Maps can open, or let a
 * failed place read take the ticket away -> red.
 */
import React from "react";
import fs from "fs";
import path from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

jest.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string) =>
      ({ "ticket.details.where": "Where", "ticket.openInMaps": "Open in Maps" })[key] ?? key,
  }),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
const mockRpc = jest.fn();
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...a: unknown[]) => mockRpc(...a) } }));
jest.mock("../../../services/sharedPurchasesService", () => ({
  fetchMySharedPurchasesSafely: async () => [],
  sharedCalendarRsvps: () => [],
}));

const { TicketWhereRow, rsvpMapsTarget } = require("../TicketWhereRow");
const { CalendarService } = require("../../../services/calendarService");

const place = { streetAddress: "123 Example Ave, Raleigh", placeName: "Secret spot", geo: { lat: 35.79, lng: -78.74 } };
const row = (over: Record<string, unknown> = {}, venue: Record<string, unknown> = {}) => ({
  approvalStatus: "approved",
  status: "going",
  ...over,
  venue: { locationText: "Secret spot · 123 Example Ave, Raleigh", isOnline: false, onlineUrl: null, place, ...venue },
});

describe("where Maps goes", () => {
  it("is the exact pin and the street, not the combined text", () => {
    expect(rsvpMapsTarget(row())).toEqual({ label: "123 Example Ave, Raleigh", geo: { lat: 35.79, lng: -78.74 } });
    expect(rsvpMapsTarget(row({}, { place: { ...place, geo: null } }))).toEqual({ label: "123 Example Ave, Raleigh", geo: null });
  });
  it("is nowhere while pending, once cancelled, online, or without a place", () => {
    expect(rsvpMapsTarget(row({ approvalStatus: "pending" }))).toBeNull();
    expect(rsvpMapsTarget(row({ status: "cancelled" }))).toBeNull();
    expect(rsvpMapsTarget(row({}, { isOnline: true }))).toBeNull();
    expect(rsvpMapsTarget(row({}, { place: null }))).toBeNull();
    expect(rsvpMapsTarget(null)).toBeNull();
  });
});

describe("the Where row", () => {
  const render = (onOpenMaps: (() => void) | null) => {
    let tree!: import("react-test-renderer").ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <TicketWhereRow streetAddress={place.streetAddress} placeName={place.placeName} onOpenMaps={onOpenMaps} divider />,
      );
    });
    const texts = tree.root
      .findAll((n) => typeof n.type === "string" && n.children.length > 0 && n.children.every((c) => typeof c === "string"))
      .map((n) => n.children.join(""));
    return { tree, texts };
  };
  const tappable = (tree: import("react-test-renderer").ReactTestRenderer, id: string) =>
    tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === "function");
  it("opens Maps from the address as well as the button", () => {
    const open = jest.fn();
    const { tree } = render(open);
    const link = tappable(tree, "issue-4508-ticket-address-link")[0];
    expect(link.props.accessibilityRole).toBe("link");
    act(() => link.props.onPress());
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("shows the street, then the place name, then the button", () => {
    const open = jest.fn();
    const { tree, texts } = render(open);
    expect(texts).toEqual(["Where", "123 Example Ave, Raleigh", "Secret spot", "Open in Maps"]);
    const button = tree.root.findAll((n) => n.props.testID === "issue-4508-ticket-open-maps" && typeof n.props.onPress === "function")[0];
    act(() => button.props.onPress());
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("keeps the address and drops the button when Maps has nowhere to go", () => {
    const { tree, texts } = render(null);
    expect(texts).toEqual(["Where", "123 Example Ave, Raleigh", "Secret spot"]);
    expect(tappable(tree, "issue-4508-ticket-address-link")).toHaveLength(0);
  });
});

describe("the ticket feed", () => {
  const rsvp = (id: string, guest: string | null) => ({
    rsvp_id: id, guest_id: guest, role: guest ? "guest" : "primary", rsvp_status: "going", approval_status: "approved",
    event_id: "e1", brand_id: "b1", location_text: "Secret spot · 123 Example Ave, Raleigh", is_online: false,
  });
  it("gives each ticket its own place", async () => {
    mockRpc.mockImplementation(async (name: string) =>
      name === "fetch_my_rsvp_places"
        ? { data: [{ rsvp_id: "r1", guest_id: "g1", lat: 35.79, lng: -78.74, place_name: "Secret spot", street_address: "123 Example Ave, Raleigh" }], error: null }
        : { data: [rsvp("r1", null), rsvp("r1", "g1")], error: null });
    const rows = await CalendarService.fetchUserGoingRsvps("u1");
    expect(rows.map((r: { venue: { place: unknown } }) => r.venue.place)).toEqual([null, place]);
  });
  it("still returns the ticket when the place can't be read", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockRpc.mockImplementation(async (name: string) =>
      name === "fetch_my_rsvp_places" ? { data: null, error: { message: "down" } } : { data: [rsvp("r1", null)], error: null });
    const rows = await CalendarService.fetchUserGoingRsvps("u1");
    expect(rows).toHaveLength(1);
    expect(rows[0].venue.place).toBeNull();
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

it("the ticket screen and the pass sheet use the exact place", () => {
  const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), "utf8");
  const screen = read("../../../../app/purchases/[kind]/[id].tsx");
  expect(screen).toMatch(/: rsvpMapsTarget\(rsvp\);/);
  expect(screen).toMatch(/onOpenMaps=\{ticketMapsActions\.canOpenMaps \? ticketMapsActions\.requestOpenMaps : null\}/);
  expect(read("../../activity/RsvpPassSheet.tsx")).toMatch(/row\.venue\.place\.streetAddress, geo: row\.venue\.place\.geo/);
});
