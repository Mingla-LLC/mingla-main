/**
 * #4691 wave C — the hotel front desk: reading the day (malformed payloads
 * included), the RPC calls, plain words for every refusal, the Today and
 * Check-in helpers, and Today / Check-in in a hotel's nav.
 *
 * Pure (no React, no RN): the service with a mocked Supabase client.
 *
 * Run: cd mingla-business && npx jest src/components/venue/__tests__/stayFrontDesk.issue4691.test.ts
 */
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: jest.fn() },
}));

import { supabase } from "../../../services/supabase";
import {
  FRONT_DESK_ERROR_CODES,
  StayFrontDeskError,
  fetchFrontDeskDay,
  frontDeskErrorCopy,
  frontDeskErrorRefetches,
  parseFrontDeskDay,
  runFrontDeskAction,
  toStayFrontDeskError,
  type StayFrontDeskDay,
} from "../../../services/stayFrontDeskService";
import { featureSetFrom } from "../../../types/venueFeatures";
import { filterVenueModulesForCapabilities } from "../venueCapabilityGate";
import { deriveVenueNav } from "../venueModules";
import {
  arrivalsToday,
  freeUnitsFor,
  frontDeskGuestName,
  frontDeskKey,
  frontDeskRowMeta,
  frontDeskTiles,
  NO_SHOW_CONFIRM,
  noShowInput,
  noShowSuccess,
  roomLabel,
  searchFrontDesk,
} from "../features/today/stayFrontDeskModel";

const rpc = supabase.rpc as unknown as jest.Mock;

const guest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  groupId: "g-1",
  lineId: "l-1",
  ordinal: 1,
  reference: "SR-ABC123",
  guestName: "Ada Obi",
  offeringId: "o-1",
  offeringName: "Deluxe Double",
  checkIn: "2026-12-01",
  checkOut: "2026-12-03",
  nights: 2,
  guests: 2,
  unitId: null,
  unitName: null,
  status: "expected",
  version: 1,
  ...over,
});

const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  venueId: "v-1",
  localDate: "2026-12-01",
  timezone: "Africa/Lagos",
  checkInTime: "14:00",
  checkOutTime: "12:00",
  totals: { rooms: 10, occupiedTonight: 3, freeTonight: 7, arriving: 1, inHouse: 2, leaving: 1 },
  arriving: [guest()],
  inHouse: [
    guest({ lineId: "l-2", reference: "SR-DEF456", guestName: "Bola Ade", status: "in_house", unitId: "u-104", unitName: "104", checkIn: "2026-11-29" }),
    guest({ lineId: "l-3", reference: "SR-GHI789", guestName: "Chi Eze", status: "in_house", unitId: "u-105", unitName: "105" }),
  ],
  leaving: [guest({ lineId: "l-4", status: "in_house", unitId: "u-201", unitName: "Garden Suite", checkIn: "2026-11-28", checkOut: "2026-12-01", nights: 3 })],
  freeUnits: [
    { unitId: "u-106", name: "106", offeringId: "o-1", offeringName: "Deluxe Double", freeThrough: null },
    { unitId: "u-301", name: "301", offeringId: "o-2", offeringName: "Family Room", freeThrough: null },
  ],
  ...over,
});

beforeEach(() => rpc.mockReset());

describe("#4691 front desk: reading the day", () => {
  it("reads every field of a well-formed day", () => {
    const day = parseFrontDeskDay(payload());
    expect(day.venueId).toBe("v-1");
    expect(day.localDate).toBe("2026-12-01");
    expect(day.checkInTime).toBe("14:00");
    expect(day.totals).toEqual({ rooms: 10, occupiedTonight: 3, freeTonight: 7, arriving: 1, inHouse: 2, leaving: 1 });
    expect(day.arriving[0]).toEqual({
      groupId: "g-1",
      lineId: "l-1",
      ordinal: 1,
      reference: "SR-ABC123",
      guestName: "Ada Obi",
      offeringId: "o-1",
      offeringName: "Deluxe Double",
      checkIn: "2026-12-01",
      checkOut: "2026-12-03",
      nights: 2,
      guests: 2,
      unitId: null,
      unitName: null,
      status: "expected",
      version: 1,
    });
    expect(day.inHouse.map((g) => g.unitName)).toEqual(["104", "105"]);
    expect(day.freeUnits).toHaveLength(2);
  });

  it("refuses a payload with no day shape", () => {
    for (const bad of [null, undefined, "day", 42, [], {}, payload({ venueId: null }), payload({ localDate: "" }), payload({ arriving: null }), payload({ inHouse: "x" }), payload({ leaving: {} })]) {
      expect(() => parseFrontDeskDay(bad)).toThrow(StayFrontDeskError);
      try {
        parseFrontDeskDay(bad);
      } catch (e) {
        expect((e as StayFrontDeskError).code).toBe("front_desk_malformed");
      }
    }
  });

  it("drops guest rows the desk cannot act on and free rooms with no ids", () => {
    const day = parseFrontDeskDay(
      payload({
        arriving: [
          guest(),
          guest({ lineId: null }),
          guest({ ordinal: 0 }),
          guest({ ordinal: 1.5 }),
          guest({ status: "teleported" }),
          "not a row",
          null,
        ],
        freeUnits: [{ unitId: "u-1", offeringId: "o-1" }, { unitId: null, offeringId: "o-1" }, { name: "x" }, 7],
      }),
    );
    expect(day.arriving).toHaveLength(1);
    expect(day.freeUnits).toEqual([{ unitId: "u-1", name: "Room", offeringId: "o-1", offeringName: "Room", freeThrough: null }]);
  });

  it("reads freeThrough as a date or null (anything else is null)", () => {
    const day = parseFrontDeskDay(
      payload({
        freeUnits: [
          { unitId: "u-1", offeringId: "o-1", freeThrough: "2026-12-02" },
          { unitId: "u-2", offeringId: "o-1", freeThrough: null },
          { unitId: "u-3", offeringId: "o-1", freeThrough: "tomorrow" },
          { unitId: "u-4", offeringId: "o-1", freeThrough: 20261202 },
        ],
      }),
    );
    expect(day.freeUnits.map((u) => u.freeThrough)).toEqual(["2026-12-02", null, null, null]);
  });

  it("fills missing totals from the lists, never negative; numeric strings read as numbers", () => {
    const day = parseFrontDeskDay(payload({ totals: { rooms: "4", occupiedTonight: 6 } }));
    expect(day.totals.rooms).toBe(4);
    expect(day.totals.freeTonight).toBe(0);
    expect(day.totals.arriving).toBe(1);
    expect(day.totals.inHouse).toBe(2);
    expect(day.totals.leaving).toBe(1);
    const blank = parseFrontDeskDay(payload({ totals: null, checkInTime: undefined, timezone: 3 }));
    expect(blank.totals.rooms).toBe(0);
    expect(blank.checkInTime).toBe("15:00");
    expect(blank.timezone).toBe("UTC");
  });

  it("a blank guest name reads as no name (the screen says Guest)", () => {
    const day = parseFrontDeskDay(payload({ arriving: [guest({ guestName: "   " })] }));
    expect(day.arriving[0]?.guestName).toBeNull();
    expect(frontDeskGuestName(day.arriving[0] as StayFrontDeskDay["arriving"][number])).toBe("Guest");
  });
});

describe("#4691 front desk: the RPC calls", () => {
  it("reads the day for the venue's today", async () => {
    rpc.mockResolvedValueOnce({ data: payload(), error: null });
    const day = await fetchFrontDeskDay("v-1", null);
    expect(rpc).toHaveBeenCalledWith("issue_4691_front_desk_day", { p_venue_id: "v-1", p_local_date: null });
    expect(day.arriving).toHaveLength(1);
  });

  it("sends one action with its expected version and answers with the refreshed day", async () => {
    rpc.mockResolvedValueOnce({ data: payload({ arriving: [] }), error: null });
    const day = await runFrontDeskAction({ action: "assign", lineId: "l-1", ordinal: 1, unitId: "u-106", expectedVersion: 3 });
    expect(rpc).toHaveBeenCalledWith("issue_4691_front_desk_action", {
      p_action: "assign",
      p_line_id: "l-1",
      p_ordinal: 1,
      p_unit_id: "u-106",
      p_expected_version: 3,
    });
    expect(day.arriving).toHaveLength(0);
    rpc.mockResolvedValueOnce({ data: payload(), error: null });
    await runFrontDeskAction({ action: "check_out", lineId: "l-4", ordinal: 1 });
    expect(rpc).toHaveBeenLastCalledWith("issue_4691_front_desk_action", {
      p_action: "check_out",
      p_line_id: "l-4",
      p_ordinal: 1,
      p_unit_id: null,
      p_expected_version: null,
    });
  });

  it("maps a refusal to its token", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "stale_write", code: "PT409" } });
    await expect(runFrontDeskAction({ action: "check_in", lineId: "l-1", ordinal: 1 })).rejects.toMatchObject({ code: "stale_write" });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "front_desk_forbidden", code: "42501" } });
    await expect(fetchFrontDeskDay("v-1", null)).rejects.toMatchObject({ code: "front_desk_forbidden" });
    rpc.mockResolvedValueOnce({ data: "garbage", error: null });
    await expect(fetchFrontDeskDay("v-1", null)).rejects.toMatchObject({ code: "front_desk_malformed" });
  });
});

describe("#4691 front desk: plain words for every refusal", () => {
  const server = [
    "front_desk_forbidden",
    "front_desk_invalid_action",
    "front_desk_unit_invalid",
    "front_desk_line_not_found",
    "front_desk_invalid_state",
    "front_desk_unit_required",
    "front_desk_unit_taken",
    "front_desk_unit_previously_released",
    "stale_write",
  ] as const;

  it("reads each server token from the error message", () => {
    for (const code of server) {
      expect(toStayFrontDeskError({ message: code }).code).toBe(code);
      expect(toStayFrontDeskError({ message: `ERROR: ${code}` }).code).toBe(code);
    }
    // The longer token never reads as a shorter one.
    expect(toStayFrontDeskError({ message: "front_desk_unit_previously_released" }).code).toBe("front_desk_unit_previously_released");
    expect(toStayFrontDeskError({ message: "TypeError: Failed to fetch" }).code).toBe("network");
    expect(toStayFrontDeskError({ message: "boom" }).code).toBe("unknown");
    expect(toStayFrontDeskError(null).code).toBe("unknown");
    const same = new StayFrontDeskError("stale_write");
    expect(toStayFrontDeskError(same)).toBe(same);
  });

  it("every code has its own plain sentence, never the token", () => {
    const seen = new Set<string>();
    for (const code of FRONT_DESK_ERROR_CODES) {
      const copy = frontDeskErrorCopy(code);
      expect(copy.length).toBeGreaterThan(10);
      expect(copy).not.toMatch(/_/);
      expect(copy.endsWith(".")).toBe(true);
      seen.add(copy);
    }
    expect(seen.size).toBe(FRONT_DESK_ERROR_CODES.length);
    expect(frontDeskErrorCopy("front_desk_unit_taken")).toBe("That room is taken that night. Pick another.");
    expect(frontDeskErrorCopy("stale_write")).toBe("Someone changed this booking. It's been refreshed.");
    expect(frontDeskErrorCopy("front_desk_unit_required")).toBe("Give this guest a room first.");
  });

  it("a conflict refetches the day; a network blip and a forbidden desk do not", () => {
    for (const code of server.filter((c) => c !== "front_desk_forbidden")) {
      expect(frontDeskErrorRefetches(code)).toBe(true);
    }
    expect(frontDeskErrorRefetches("network")).toBe(false);
    expect(frontDeskErrorRefetches("front_desk_forbidden")).toBe(false);
  });
});

describe("#4691 front desk: Today and Check-in helpers", () => {
  const day = parseFrontDeskDay(payload());

  it("the four room tiles, in order", () => {
    expect(frontDeskTiles(day).map((t) => [t.label, t.value])).toEqual([
      ["Arriving", 1],
      ["In house", 2],
      ["Leaving", 1],
      ["Free tonight", 7],
    ]);
    expect(frontDeskTiles(day)[0]?.sub).toBe("Check-in from 14:00");
    expect(frontDeskTiles(day)[3]?.sub).toBe("of 10 rooms");
  });

  it("arrivals keep the rooms checked in today (Checked in + Undo), not earlier arrivals", () => {
    const rows = arrivalsToday(day);
    expect(rows.map((g) => [g.lineId, g.status])).toEqual([
      ["l-1", "expected"],
      ["l-3", "in_house"],
    ]);
  });

  it("free rooms are offered for the guest's room type only", () => {
    const ada = day.arriving[0] as StayFrontDeskDay["arriving"][number];
    expect(freeUnitsFor(day, ada).map((u) => u.unitId)).toEqual(["u-106"]);
    expect(freeUnitsFor(day, { ...ada, offeringId: "o-9" })).toEqual([]);
  });

  it("a room is offered only when it is free through the guest's check-out (as assign checks)", () => {
    // Ada stays 2026-12-01 .. 2026-12-03 (check-out morning).
    const ada = day.arriving[0] as StayFrontDeskDay["arriving"][number];
    const withThrough = parseFrontDeskDay(
      payload({
        freeUnits: [
          { unitId: "u-a", name: "A", offeringId: "o-1", freeThrough: "2026-12-02" },
          { unitId: "u-b", name: "B", offeringId: "o-1", freeThrough: "2026-12-03" },
          { unitId: "u-c", name: "C", offeringId: "o-1", freeThrough: "2026-12-10" },
          { unitId: "u-d", name: "D", offeringId: "o-1", freeThrough: null },
        ],
      }),
    );
    expect(freeUnitsFor(withThrough, ada).map((u) => u.unitId)).toEqual(["u-b", "u-c", "u-d"]);
    // A one-night guest can take the room someone else holds from tomorrow.
    expect(freeUnitsFor(withThrough, { ...ada, checkOut: "2026-12-02" }).map((u) => u.unitId)).toEqual([
      "u-a",
      "u-b",
      "u-c",
      "u-d",
    ]);
  });

  it("no-show: the action for that room of the line, at the version read, with its confirm and toast words", async () => {
    const ada = day.arriving[0] as StayFrontDeskDay["arriving"][number];
    expect(noShowInput({ ...ada, ordinal: 2, version: 4 })).toEqual({
      action: "no_show",
      lineId: "l-1",
      ordinal: 2,
      expectedVersion: 4,
    });
    expect(NO_SHOW_CONFIRM).toBe("Mark as no-show? The room is freed for the rest of the stay.");
    expect(noShowSuccess(ada)).toBe("Ada Obi marked as a no-show");
    expect(noShowSuccess({ ...ada, guestName: null })).toBe("Guest marked as a no-show");
    rpc.mockResolvedValueOnce({ data: payload({ arriving: [] }), error: null });
    await runFrontDeskAction(noShowInput(ada));
    expect(rpc).toHaveBeenLastCalledWith("issue_4691_front_desk_action", {
      p_action: "no_show",
      p_line_id: "l-1",
      p_ordinal: 1,
      p_unit_id: null,
      p_expected_version: 1,
    });
  });

  it("row words and room names", () => {
    expect(frontDeskRowMeta(day.arriving[0] as StayFrontDeskDay["arriving"][number])).toBe("Deluxe Double · 2 nights");
    expect(frontDeskRowMeta({ ...(day.arriving[0] as StayFrontDeskDay["arriving"][number]), nights: 1 })).toBe("Deluxe Double · 1 night");
    expect(roomLabel("104")).toBe("Room 104");
    expect(roomLabel("Garden Suite")).toBe("Garden Suite");
    expect(roomLabel(null)).toBeNull();
    expect(roomLabel("  ")).toBeNull();
    expect(frontDeskKey({ lineId: "l-1", ordinal: 2 })).toBe("l-1:2");
  });

  it("search finds a guest by name or booking code, over arrivals and in house", () => {
    expect(searchFrontDesk(day, "").arriving).toHaveLength(1);
    expect(searchFrontDesk(day, "").inHouse).toHaveLength(2);
    expect(searchFrontDesk(day, "ada").arriving.map((g) => g.lineId)).toEqual(["l-1"]);
    expect(searchFrontDesk(day, "def456").inHouse.map((g) => g.lineId)).toEqual(["l-2"]);
    expect(searchFrontDesk(day, "  CHI ").inHouse.map((g) => g.lineId)).toEqual(["l-3"]);
    const none = searchFrontDesk(day, "zzz");
    expect(none.arriving).toEqual([]);
    expect(none.inHouse).toEqual([]);
  });
});

describe("#4691 front desk: a hotel's nav has Today and Check-in", () => {
  it("rooms alone bring Today and Check-in, with or without a space", () => {
    for (const activeSpaceCount of [0, 2]) {
      const nav = deriveVenueNav({ features: featureSetFrom({ stays: true }), activeSpaceCount });
      expect(nav).toContain("today");
      expect(nav).toContain("checkin");
      expect(nav.indexOf("rooms")).toBeLessThan(nav.indexOf("today"));
    }
    const hotel = deriveVenueNav({ features: featureSetFrom({ stays: true, menu: true, room_service: true }), activeSpaceCount: 0 });
    expect(hotel).toEqual(expect.arrayContaining(["overview", "rooms", "today", "requests", "checkin", "menu", "settings"]));
  });

  it("a venue without rooms or a booking feature still has no Today or Check-in", () => {
    const nav = deriveVenueNav({ features: featureSetFrom({ menu: true }), activeSpaceCount: 1 });
    expect(nav).not.toContain("today");
    expect(nav).not.toContain("checkin");
  });

  it("check-in staff at a hotel see Today and Check-in", () => {
    const nav = deriveVenueNav({ features: featureSetFrom({ stays: true }), activeSpaceCount: 0 });
    expect(filterVenueModulesForCapabilities(nav, true, ["venue.check_in"])).toEqual(["today", "checkin"]);
  });
});
