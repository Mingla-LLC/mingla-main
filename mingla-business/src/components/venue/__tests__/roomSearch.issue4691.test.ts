/**
 * #4691 room search and room lifecycle — the pure halves:
 *  - the shared matcher (`@mingla/brand-rendering/stayRoomSearch`): numbers
 *    match the start of a room number, words match partially, ranking;
 *  - the guest room list: the 4+ room types rule (D5), the party divider,
 *    suggestion chips;
 *  - front desk: check-in search with a "why", Give a room search and the
 *    taken-room hint;
 *  - Requests search, Rooms list filter + room chips, QR codes search + chips;
 *  - the room lifecycle service: request shapes, free rooms parsing, copy;
 *  - holding the room staff picked after a reservation (D1);
 *  - the Host copy of the matcher (stayRoomMatch.ts, kept out of the boot
 *    chunk) answers exactly like the shared one.
 *
 * Run: cd mingla-business && npx jest --maxWorkers=2 src/components/venue/__tests__/roomSearch.issue4691.test.ts
 */
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: jest.fn(), functions: { invoke: jest.fn() } },
}));

import {
  compareRoomNames,
  filterGuestRooms,
  firstRoomNumber,
  guestRoomSuggestions,
  isExactRoomMatch,
  normalizeRoomSearch,
  rankRoomMatches,
  roomNameMatches,
  roomTypeMatches,
  showGuestRoomSearch,
  splitRoomsByParty,
  stayRoomBusyLine,
  stayRoomDisplayName,
  type StayRoomSearchUnit,
} from "@mingla/brand-rendering/stayRoomSearch";

import * as shared from "@mingla/brand-rendering/stayRoomSearch";

import * as hostCopy from "../../stay/stayRoomMatch";
import { supabase } from "../../../services/supabase";
import {
  fetchStayFreeUnits,
  parseStayFreeUnits,
  stayRoomAction,
  stayRoomErrorCopy,
} from "../../../services/stayInventoryService";
import { parseFrontDeskDay } from "../../../services/stayFrontDeskService";
import type { StayOfferingRecord } from "../../../types/stayInventory";
import type {
  StayStaffReservationGroup,
  StayStaffReservationSummary,
} from "../../../types/stayReservation";
import { holdPickedRoom } from "../../stay/stayPickedRoomHold";
import {
  matchesStayInventoryFilter,
  matchingStayUnitNames,
  stayUnitMatchChips,
} from "../../stay/stayInventoryPresentation";
import { searchStayReservations } from "../../stay/stayReservationSearch";
import { filterQrSpots, qrSpotChips, qrSpotCountLine } from "../qrSpotSearch";
import {
  frontDeskMatchWhy,
  giveRoomCountLine,
  searchFrontDesk,
  searchGiveRoom,
} from "../features/today/stayFrontDeskModel";

const invoke = supabase.functions.invoke as unknown as jest.Mock;
const rpc = supabase.rpc as unknown as jest.Mock;

const deluxe = Array.from({ length: 20 }, (_, i) => `Room ${101 + i}`);
const suites = Array.from({ length: 8 }, (_, i) => `Suite ${i + 1}`);

beforeEach(() => {
  invoke.mockReset();
  rpc.mockReset();
});

describe("#4691 the shared room matcher", () => {
  it("normalises case, accents and punctuation", () => {
    expect(normalizeRoomSearch("  Suíte-3 ")).toBe("suite 3");
    expect(normalizeRoomSearch("ROOM  104!")).toBe("room 104");
    expect(normalizeRoomSearch(null)).toBe("");
  });

  it("a number matches the start of the room number", () => {
    expect(deluxe.filter((n) => roomNameMatches(n, "10"))).toEqual([
      "Room 101", "Room 102", "Room 103", "Room 104", "Room 105", "Room 106", "Room 107", "Room 108", "Room 109",
    ]);
    expect(deluxe.filter((n) => roomNameMatches(n, "104"))).toEqual(["Room 104"]);
    expect(roomNameMatches("Room 1104", "104")).toBe(false);
    expect(roomNameMatches("Garden Suite", "1")).toBe(false);
    expect(firstRoomNumber("Room 104")).toBe("104");
  });

  it("words match partially and every word must match", () => {
    expect(roomNameMatches("Suite 3", "sui 3")).toBe(true);
    expect(roomNameMatches("Suite 3", "suite 4")).toBe(false);
    expect(roomNameMatches("Lagoon Suite", "goon")).toBe(true);
    expect(roomNameMatches("Room 101", "")).toBe(true);
  });

  it("ranks the exact room first, then natural order", () => {
    expect(rankRoomMatches(["Room 10", "Room 2", "Room 1"], "")).toEqual(["Room 1", "Room 2", "Room 10"]);
    expect(rankRoomMatches(["Room 109", "Room 10", "Room 101"], "10")).toEqual(["Room 10", "Room 101", "Room 109"]);
    expect(rankRoomMatches([...suites, ...deluxe], "suite 3")).toEqual(["Suite 3"]);
    expect(isExactRoomMatch("Room 104", "104")).toBe(true);
    expect(isExactRoomMatch("Room 1040", "104")).toBe(false);
    expect(compareRoomNames("Room 2", "Room 10")).toBeLessThan(0);
  });

  it("room types match their name, summary or amenities", () => {
    expect(roomTypeMatches(["Lagoon Suite", null, "Bathtub", "King bed"], "bath")).toBe(true);
    expect(roomTypeMatches("Garden Room", "lagoon")).toBe(false);
    expect(stayRoomDisplayName("7")).toBe("Room 7");
    expect(stayRoomDisplayName("Suite 3")).toBe("Suite 3");
  });
});

const guestRooms = [
  { name: "Garden Room", amenities: ["Queen bed", "Garden view", "Shower"], maxGuests: 2 },
  { name: "Deluxe Lagoon Room", amenities: ["King bed", "Lagoon view", "Balcony"], maxGuests: 3 },
  { name: "Lagoon Suite", amenities: ["King bed", "Lagoon view", "Lounge", "Bathtub"], maxGuests: 4 },
  { name: "Family Villa", amenities: ["Two bedrooms", "Garden", "Kitchen"], maxGuests: 6 },
];

describe("#4691 guest room list (D5 and the party divider)", () => {
  it("shows the search only with 4 or more room types", () => {
    expect(showGuestRoomSearch(1)).toBe(false);
    expect(showGuestRoomSearch(3)).toBe(false);
    expect(showGuestRoomSearch(4)).toBe(true);
    expect(showGuestRoomSearch(9)).toBe(true);
  });

  it("filters room types by what the guest wants", () => {
    expect(filterGuestRooms(guestRooms, "lagoon").map((r) => r.name)).toEqual(["Deluxe Lagoon Room", "Lagoon Suite"]);
    expect(filterGuestRooms(guestRooms, "bath").map((r) => r.name)).toEqual(["Lagoon Suite"]);
    expect(filterGuestRooms(guestRooms, "king balcony").map((r) => r.name)).toEqual(["Deluxe Lagoon Room"]);
    expect(filterGuestRooms(guestRooms, "sauna")).toEqual([]);
  });

  it("moves rooms too small for the party under the divider", () => {
    const split = splitRoomsByParty(guestRooms, 3);
    expect(split.fit.map((r) => r.name)).toEqual(["Deluxe Lagoon Room", "Lagoon Suite", "Family Villa"]);
    expect(split.tooSmall.map((r) => r.name)).toEqual(["Garden Room"]);
    expect(splitRoomsByParty(guestRooms, 1).tooSmall).toEqual([]);
  });

  it("suggests the most common amenity words", () => {
    const words = guestRoomSuggestions(guestRooms);
    expect(words).toHaveLength(4);
    expect(words.slice(0, 3).sort()).toEqual(["garden", "king", "lagoon"]);
    expect(words).not.toContain("bed");
    expect(words).not.toContain("view");
  });
});

const day = parseFrontDeskDay({
  venueId: "v-1",
  localDate: "2026-12-02",
  timezone: "Africa/Lagos",
  checkInTime: "14:00",
  checkOutTime: "12:00",
  totals: {},
  arriving: [
    { groupId: "g-2", lineId: "l-2", ordinal: 1, reference: "ST-41C0A9D2", guestName: "Tunde Bakare", offeringId: "o-1", offeringName: "Deluxe Lagoon Room", checkIn: "2026-12-02", checkOut: "2026-12-05", nights: 3, guests: 2, unitId: null, unitName: null, status: "expected", version: 1 },
    { groupId: "g-3", lineId: "l-3", ordinal: 1, reference: "ST-7F3B1E08", guestName: "Ngozi Eze", offeringId: "o-2", offeringName: "Lagoon Suite", checkIn: "2026-12-02", checkOut: "2026-12-03", nights: 1, guests: 2, unitId: "u-s3", unitName: "Suite 3", status: "expected", version: 1 },
  ],
  inHouse: [
    { groupId: "g-1", lineId: "l-1", ordinal: 1, reference: "ST-8569E273", guestName: "Demo Guest", offeringId: "o-1", offeringName: "Deluxe Lagoon Room", checkIn: "2026-12-01", checkOut: "2026-12-03", nights: 2, guests: 2, unitId: "u-104", unitName: "104", status: "in_house", version: 2 },
  ],
  leaving: [],
  freeUnits: [
    { unitId: "u-101", name: "101", offeringId: "o-1", offeringName: "Deluxe Lagoon Room", freeThrough: null },
    { unitId: "u-105", name: "105", offeringId: "o-1", offeringName: "Deluxe Lagoon Room", freeThrough: null },
    { unitId: "u-110", name: "110", offeringId: "o-1", offeringName: "Deluxe Lagoon Room", freeThrough: null },
  ],
});

describe("#4691 front desk search", () => {
  it("check-in finds a room by part of its number and says why", () => {
    const hit = searchFrontDesk(day, "104");
    expect(hit.inHouse.map((g) => g.guestName)).toEqual(["Demo Guest"]);
    expect(hit.arriving).toEqual([]);
    expect(hit.why["l-1:1"]).toBe("Room");
    expect(searchFrontDesk(day, "10").inHouse).toHaveLength(1);
    expect(searchFrontDesk(day, "suite 3").arriving.map((g) => g.guestName)).toEqual(["Ngozi Eze"]);
  });

  it("matches a surname and any part of the booking code", () => {
    expect(searchFrontDesk(day, "bakare").why["l-2:1"]).toBe("Name");
    expect(searchFrontDesk(day, "e273").why["l-1:1"]).toBe("Code");
    expect(frontDeskMatchWhy(day.arriving[0]!, "zzz")).toBeNull();
    const all = searchFrontDesk(day, "");
    expect(all.arriving).toHaveLength(2);
    expect(all.why).toEqual({});
  });

  it("Give a room searches the free rooms, exact first, with the count", () => {
    const found = searchGiveRoom(day.freeUnits, "10");
    expect(found.units.map((u) => u.name)).toEqual(["101", "105"]);
    expect(searchGiveRoom(day.freeUnits, "110").units.map((u) => u.name)).toEqual(["110"]);
    expect(giveRoomCountLine(2, 3, true)).toBe("2 of 3 free rooms match");
    expect(giveRoomCountLine(3, 3, false)).toBe("3 free rooms for these nights");
  });

  it("a busy room typed exactly says who has it instead of going missing", () => {
    const busy = [{ unitId: "u-104", name: "104", line: "Demo Guest is in Room 104." }];
    const found = searchGiveRoom(day.freeUnits, "104", busy);
    expect(found.units).toEqual([]);
    expect(found.taken?.line).toBe("Demo Guest is in Room 104.");
    expect(searchGiveRoom(day.freeUnits, "10", busy).taken).toBeNull();
  });
});

const summary = (over: Partial<StayStaffReservationSummary>): StayStaffReservationSummary =>
  ({
    groupId: "g",
    publicReference: "ST-8569E273",
    guest: { name: "Demo Guest", email: "demo@example.com" },
    ...over,
  }) as StayStaffReservationSummary;

describe("#4691 Requests search", () => {
  const groups = [
    summary({ groupId: "a" }),
    summary({ groupId: "b", publicReference: "ST-41C0A9D2", guest: { name: "Tunde Bakare" } }),
    { ...summary({ groupId: "c", publicReference: "ST-0B9D44A1", guest: { name: "Kemi Adeyemi" } }), roomNames: ["110"] } as StayStaffReservationSummary,
  ];
  it("matches guest, booking code and a room the row carries", () => {
    expect(searchStayReservations(groups, "bakare").map((g) => g.groupId)).toEqual(["b"]);
    expect(searchStayReservations(groups, "e273").map((g) => g.groupId)).toEqual(["a"]);
    expect(searchStayReservations(groups, "110").map((g) => g.groupId)).toEqual(["c"]);
    expect(searchStayReservations(groups, "")).toHaveLength(3);
    expect(searchStayReservations(groups, "nobody")).toEqual([]);
  });
});

const offering = (over: Partial<StayOfferingRecord>): StayOfferingRecord =>
  ({
    id: "o-1",
    kind: "room",
    name: "Deluxe Lagoon Room",
    status: "live",
    units: deluxe.map((name, i) => ({ id: `u-${i}`, name, status: i === 19 ? "archived" : "active", version: 1 })),
    ...over,
  }) as StayOfferingRecord;

describe("#4691 Rooms list search", () => {
  it("a room number finds its room type, with the matching rooms as chips", () => {
    const room = offering({});
    expect(matchesStayInventoryFilter({ offering: room, filter: "all", search: "101" })).toBe(true);
    expect(matchesStayInventoryFilter({ offering: room, filter: "place", search: "101" })).toBe(false);
    expect(matchesStayInventoryFilter({ offering: room, filter: "all", search: "suite" })).toBe(false);
    expect(stayUnitMatchChips(room, "101")).toEqual({ chips: ["Room 101"], more: 0, only: "Room 101" });
    const many = stayUnitMatchChips(room, "1");
    expect(many.chips).toHaveLength(6);
    expect(many.more).toBe(13);
    expect(many.only).toBeNull();
  });

  it("removed rooms never match, and a name match shows no chips", () => {
    const room = offering({});
    expect(matchingStayUnitNames(room, "120")).toEqual([]);
    expect(stayUnitMatchChips(room, "lagoon")).toEqual({ chips: [], more: 0, only: null });
  });
});

describe("#4691 QR codes search", () => {
  const spots = [
    ...deluxe.map((label) => ({ kind: "room_unit" as const, label })),
    { kind: "table" as const, label: "Table 11" },
  ];
  it("filters by search and by Rooms / Tables", () => {
    expect(filterQrSpots(spots, "11", "all").map((s) => s.label)).toEqual([
      "Room 110", "Room 111", "Room 112", "Room 113", "Room 114", "Room 115", "Room 116", "Room 117", "Room 118", "Room 119", "Table 11",
    ]);
    expect(filterQrSpots(spots, "11", "table").map((s) => s.label)).toEqual(["Table 11"]);
    expect(filterQrSpots(spots, "", "room")).toHaveLength(20);
    expect(qrSpotCountLine(11, 21, "11")).toBe("11 of 21 codes match");
    expect(qrSpotCountLine(21, 21, "")).toBe("Showing 21 codes");
  });
  it("hides a chip with no codes", () => {
    expect(qrSpotChips(spots).map((c) => c.label)).toEqual(["All 21", "Rooms", "Tables"]);
    expect(qrSpotChips(spots.slice(0, 3)).map((c) => c.id)).toEqual(["all", "room"]);
  });
});

describe("#4691 room lifecycle service", () => {
  it("sends one room action with the room type's version", async () => {
    invoke.mockResolvedValue({ data: { kind: "success", data: { inventory: { offerings: [] } }, requestId: "r" }, error: null });
    await stayRoomAction({ venueId: "v-1", unitId: "u-1", op: "rename", expectedVersion: 7, name: "  Room 121 " });
    expect(invoke).toHaveBeenCalledWith("manage-stay-inventory", {
      body: { action: "room_action", venueId: "v-1", payload: { unitId: "u-1", op: "rename", name: "Room 121" }, expectedVersion: 7 },
    });
    await stayRoomAction({ venueId: "v-1", unitId: "u-1", op: "remove", expectedVersion: 8 });
    expect(invoke.mock.calls[1][1].body.payload).toEqual({ unitId: "u-1", op: "remove" });
  });

  it("reads free rooms defensively", async () => {
    invoke.mockResolvedValue({
      data: {
        kind: "success",
        requestId: "r",
        data: {
          units: [
            { unitId: "u-1", offeringId: "o-1", offeringName: "Deluxe", name: "104", status: "active", free: false, reason: "in_house", guestName: "Demo Guest" },
            { unitId: "u-2", offeringId: "o-1", offeringName: "Deluxe", name: "105", status: "active", free: true, reason: null, guestName: null },
            { unitId: "u-3", offeringId: "o-1", name: "106", free: false, reason: "weird" },
            { offeringId: "o-1", name: "no id" },
          ],
        },
      },
      error: null,
    });
    const units = await fetchStayFreeUnits({ venueId: "v-1", checkIn: "2026-12-12", checkOut: "2026-12-14" });
    expect(invoke.mock.calls[0][1].body).toEqual({
      action: "free_units",
      venueId: "v-1",
      payload: { checkIn: "2026-12-12", checkOut: "2026-12-14" },
      expectedVersion: null,
    });
    expect(units.map((u) => [u.name, u.free, u.reason])).toEqual([
      ["104", false, "in_house"],
      ["105", true, null],
      ["106", false, "booked"],
    ]);
    expect(parseStayFreeUnits(null)).toEqual([]);
    expect(parseStayFreeUnits({ units: "x" })).toEqual([]);
  });

  it("says why a room can't be removed or taken out of service", () => {
    expect(stayRoomErrorCopy(new Error("stay_room_booked"), "remove", "Room 104")).toBe(
      "Room 104 can't be removed yet. A guest is booked into it. Remove it after the stay ends, or set it out of service.",
    );
    expect(stayRoomErrorCopy(new Error("stay_room_booked"), "out_of_service", "Room 104")).toMatch(/^Room 104 can't go out of service yet\./);
    expect(stayRoomErrorCopy(new Error("stay_inventory_has_bookings"), "remove_type", null)).toBe(
      "This room type has upcoming bookings, so it can't be removed. Pause it instead.",
    );
    expect(stayRoomErrorCopy(new Error("stay_room_last_room"), "remove", "Room 1")).toMatch(/last room/);
    expect(stayRoomErrorCopy(new Error("stay_room_name_taken"), "rename", "Room 1")).toMatch(/already has that name/);
    for (const code of ["stay_room_booked", "stay_inventory_has_bookings", "boom"]) {
      expect(stayRoomErrorCopy(new Error(code), "remove", "Room 1")).not.toMatch(/stay_|—/);
    }
  });

  it("names why a room is not free", () => {
    const unit = (over: Partial<StayRoomSearchUnit>): StayRoomSearchUnit => ({
      unitId: "u", offeringId: "o", offeringName: "Deluxe", name: "104", free: false, reason: "booked", guestName: null, ...over,
    });
    expect(stayRoomBusyLine(unit({ reason: "in_house", guestName: "Demo Guest" }))).toBe("Demo Guest is in Room 104.");
    expect(stayRoomBusyLine(unit({ reason: "out_of_service", name: "Room 112" }))).toBe("Room 112 is out of service.");
    expect(stayRoomBusyLine(unit({}))).toBe("Room 104 is booked for these nights.");
  });
});

describe("#4691 D1: holding the room staff picked", () => {
  const unit: StayRoomSearchUnit = {
    unitId: "u-104", offeringId: "o-1", offeringName: "Deluxe", name: "Room 104", free: true, reason: null, guestName: null,
  };
  const group = (state: string): StayStaffReservationGroup =>
    ({
      state,
      guest: { name: "Tunde Bakare" },
      lines: [{ lineId: "l-9", offeringId: "o-1", kind: "room", roomCheckIn: "2026-12-12" }],
    }) as unknown as StayStaffReservationGroup;
  const dayWith = (unitName: string): Record<string, unknown> => ({
    venueId: "v-1", localDate: "2026-12-12", arriving: [{ lineId: "l-9", ordinal: 1, status: "expected", unitName }], inHouse: [], leaving: [],
  });

  it("assigns the picked room on the room type's line", async () => {
    rpc.mockResolvedValueOnce({ data: dayWith("Room 104"), error: null });
    const result = await holdPickedRoom({ venueId: "v-1", group: group("confirmed"), unit });
    expect(rpc).toHaveBeenCalledWith("issue_4691_front_desk_action", {
      p_action: "assign", p_line_id: "l-9", p_ordinal: 1, p_unit_id: "u-104", p_expected_version: null,
    });
    expect(result).toEqual({ held: true, message: "Room 104 is held for Tunde Bakare." });
  });

  it("keeps the booking and names the guest's room when it was taken meanwhile", async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { message: "front_desk_unit_taken" } })
      .mockResolvedValueOnce({ data: dayWith("Room 109"), error: null });
    const result = await holdPickedRoom({ venueId: "v-1", group: group("confirmed"), unit });
    expect(result).toEqual({
      held: false,
      message: "Room 104 was taken meanwhile; the guest has Room 109. Change it at the front desk.",
    });
  });

  it("does not assign before a payment-link guest has paid", async () => {
    const result = await holdPickedRoom({ venueId: "v-1", group: group("instant_payment_pending"), unit });
    expect(rpc).not.toHaveBeenCalled();
    expect(result.held).toBe(false);
  });
});

describe("#4691 the Host copy of the matcher never drifts from the shared rule", () => {
  const names = [...deluxe, ...suites, "Garden Suite", "7", "Room 1104", "Suíte-12", "Lagoon Villa 2B", ""];
  const queries = ["", "10", "104", "1", "11", "suite", "sui 3", "SUITE 3", "lag", "2b", "garden suite", "7", "room 7", "zzz", "  ", "suite-1"];
  it("matches, ranks and names rooms the same way", () => {
    for (const q of queries) {
      expect(hostCopy.normalizeRoomSearch(q)).toBe(shared.normalizeRoomSearch(q));
      expect(hostCopy.roomSearchTokens(q)).toEqual(shared.roomSearchTokens(q));
      expect(hostCopy.rankRoomMatches(names, q)).toEqual(shared.rankRoomMatches(names, q));
      expect(hostCopy.roomTypeMatches(["Lagoon Suite", "King bed"], q)).toBe(shared.roomTypeMatches(["Lagoon Suite", "King bed"], q));
      for (const n of names) {
        expect([n, q, hostCopy.roomNameMatches(n, q)]).toEqual([n, q, shared.roomNameMatches(n, q)]);
        expect([n, q, hostCopy.isExactRoomMatch(n, q)]).toEqual([n, q, shared.isExactRoomMatch(n, q)]);
      }
    }
    for (const n of names) {
      expect(hostCopy.firstRoomNumber(n)).toBe(shared.firstRoomNumber(n));
      expect(hostCopy.stayRoomDisplayName(n)).toBe(shared.stayRoomDisplayName(n));
    }
    const unit = { unitId: "u", offeringId: "o", offeringName: "D", name: "104", free: false, reason: "in_house" as const, guestName: "Ada" };
    expect(hostCopy.stayRoomBusyLine(unit)).toBe(shared.stayRoomBusyLine(unit));
    expect(hostCopy.stayRoomBusyLine({ ...unit, reason: "out_of_service" })).toBe(shared.stayRoomBusyLine({ ...unit, reason: "out_of_service" }));
    expect(hostCopy.stayRoomBusyLine({ ...unit, guestName: null, reason: "booked" })).toBe(shared.stayRoomBusyLine({ ...unit, guestName: null, reason: "booked" }));
  });

  it("the Host copy exports every Host-used function the shared rule has", () => {
    for (const key of Object.keys(hostCopy)) {
      expect(typeof (shared as Record<string, unknown>)[key]).toBe("function");
    }
  });
});
