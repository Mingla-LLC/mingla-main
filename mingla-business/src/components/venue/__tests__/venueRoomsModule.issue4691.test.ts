/**
 * #4691 — hotels open in the venue layout: the Rooms module, Room service, the
 * "Hotel & resort" type, the retired Stay workspace's deep links, the Rooms
 * views of Availability & pricing and Requests, and the room QR to-do.
 *
 * Pure (no React, no RN): the nav, feature, capability and QR rules.
 *
 * Run: cd mingla-business && npx jest src/components/venue/__tests__/venueRoomsModule.issue4691.test.ts
 */

import {
  FEATURE_COPY,
  FEATURE_PARENTS,
  SWITCHABLE_FEATURES,
  VENUE_FEATURE_KEYS,
  backfilledFeatureSet,
  builtPreset,
  featureCascade,
  featureSetFrom,
  venueTypeOption,
  type VenueFeatureSet,
} from "../../../types/venueFeatures";
import { featureSwitchConfirm } from "../features/featureSwitchModel";
import { spotNeedsServingChoice, type QrSpot } from "../qrSpots";
import {
  filterVenueModulesForCapabilities,
} from "../venueCapabilityGate";
import {
  VENUE_MODULES,
  deriveVenueNav,
  navFeatures,
  parseVenueModuleParam,
  venueModuleGroupLabel,
  venueUsesSpaces,
} from "../venueModules";
import {
  hotelAvailabilityView,
  scopedStaffSeesRoomAvailability,
  scopedStaffSeesRoomRequests,
  sellsMoreThanRooms,
} from "../hotelVenueModel";
import { deriveVenueRailModules } from "../venueRail";
import { moduleSelfScrolls } from "../venueShellScroll";
import { defaultStayRequestsTab } from "../../stay/stayRequestsTabModel";

const hotel = (extra: Record<string, boolean> = {}): VenueFeatureSet =>
  featureSetFrom({ stays: true, ...extra });

describe("#4691 Rooms in the venue nav", () => {
  it("Rooms shows only when the venue sells rooms, first under Offers", () => {
    const nav = deriveVenueNav({ features: hotel({ menu: true }), activeSpaceCount: 0 });
    expect(nav).toContain("rooms");
    expect(nav.indexOf("rooms")).toBe(nav.indexOf("overview") + 1);
    expect(nav.indexOf("rooms")).toBeLessThan(nav.indexOf("offers"));
    expect(VENUE_MODULES.rooms.label).toBe("Rooms");
    expect(venueModuleGroupLabel("rooms", nav)).toBe("Offers");
    const rail = deriveVenueRailModules(nav).filter((row) => row.group === "Offers");
    expect(rail[0]?.key).toBe("rooms");

    for (const features of [
      featureSetFrom({ menu: true }),
      featureSetFrom({ entry: true, private_hire: true }),
      backfilledFeatureSet({ reservationsEnabled: true }),
    ]) {
      expect(deriveVenueNav({ features, activeSpaceCount: 1 })).not.toContain("rooms");
    }
  });

  it("a hotel uses the feature layout even with no space, and Requests holds its room requests", () => {
    expect(venueUsesSpaces({ features: hotel(), activeSpaceCount: 0 })).toBe(true);
    expect(venueUsesSpaces({ features: featureSetFrom({ menu: true }), activeSpaceCount: 0 })).toBe(false);
    const nav = deriveVenueNav({ features: hotel(), activeSpaceCount: 0 });
    expect(nav).toEqual(expect.arrayContaining(["rooms", "availability", "requests", "settings"]));
    // Without a hire feature Requests is there for rooms alone.
    expect(deriveVenueNav({ features: featureSetFrom({ entry: true }), activeSpaceCount: 1 })).not.toContain("requests");
  });

  it("a hotel's loading frame keeps Rooms on (the backfill for a stay)", () => {
    const frame = backfilledFeatureSet({ reservationsEnabled: false, isStay: true });
    expect(frame.stays.enabled).toBe(true);
    expect(deriveVenueNav({ features: frame, activeSpaceCount: 0 })).toContain("rooms");
  });

  it("a hotel with no stored features follows its preset and keeps Rooms", () => {
    const features = navFeatures({
      features: backfilledFeatureSet({ reservationsEnabled: false, isStay: true }),
      activeSpaceCount: 0,
      venueCategory: "stay",
      noStoredFeatures: true,
    });
    expect(features.stays.enabled).toBe(true);
    expect(features.menu.enabled).toBe(true);
    expect(features.room_service.enabled).toBe(true);
  });

  it("Rooms owns its scroll (the inventory manager's list and editor)", () => {
    expect(moduleSelfScrolls("rooms")).toBe(true);
  });
});

describe("#4691 Room service and the Hotel & resort type", () => {
  it("room_service is a switchable key that needs Rooms and Menu; Rooms is never switched here", () => {
    expect(VENUE_FEATURE_KEYS).toContain("room_service");
    expect(SWITCHABLE_FEATURES).toContain("room_service");
    expect(SWITCHABLE_FEATURES).not.toContain("stays");
    expect(FEATURE_PARENTS.room_service).toEqual(["stays", "menu"]);
    expect(FEATURE_COPY.room_service).toEqual({ label: "Room service", summary: "Guests order to their room by QR" });
    expect(FEATURE_COPY.stays).toEqual({ label: "Rooms", summary: "Rooms by the night" });
  });

  it("turning Room service on turns Menu on too; turning Menu off turns Room service off", () => {
    const on = featureCascade(hotel(), "room_service", true);
    expect(on).toEqual(["menu"]);
    expect(featureSwitchConfirm("room_service", true, on)?.body).toBe(
      "Room service needs Menu, so it turns on too.",
    );
    const off = featureCascade(hotel({ menu: true, room_service: true }), "menu", false);
    expect(off).toEqual(["room_service"]);
    expect(featureSwitchConfirm("menu", false, off)?.body).toBe(
      "Room service needs Menu, so it turns off too.",
    );
  });

  it("the stay type reads Hotel & resort and starts with the hotel's usual features", () => {
    const stay = venueTypeOption("stay");
    expect(stay?.label).toBe("Hotel & resort");
    expect(stay?.description).toBe("Hotels, resorts and short stays");
    expect(stay?.preset).toEqual(["stays", "menu", "room_service", "kitchen_screens", "till"]);
    // Rooms comes with the type, never as a preset switch.
    expect(builtPreset("stay")).toEqual(["menu", "room_service", "kitchen_screens", "till"]);
  });
});

describe("#4691 the retired Stay workspace's deep links", () => {
  it("map onto the venue modules", () => {
    expect(parseVenueModuleParam("rooms_places")).toBe("rooms");
    expect(parseVenueModuleParam("availability_pricing")).toBe("availability");
    expect(parseVenueModuleParam("table_reservations")).toBe("reservations");
    expect(parseVenueModuleParam("settings")).toBe("settings");
    expect(parseVenueModuleParam("rooms")).toBe("rooms");
  });

  it("never match an inherited property", () => {
    for (const bad of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
      expect(parseVenueModuleParam(bad)).toBeUndefined();
    }
  });
});

describe("#4691 staff and the Rooms views", () => {
  const nav = deriveVenueNav({ features: hotel({ private_hire: true }), activeSpaceCount: 1 });

  it("Rooms has no staff capability; the stay grants open Availability & pricing and Requests", () => {
    expect(nav).toContain("rooms");
    const everything = filterVenueModulesForCapabilities(nav, true, [
      "venue.manage_offers",
      "venue.manage_bookings",
      "stay.view_availability",
      "stay.manage_reservations",
    ]);
    expect(everything).not.toContain("rooms");
    expect(filterVenueModulesForCapabilities(nav, true, ["stay.view_availability"])).toEqual(["availability"]);
    expect(filterVenueModulesForCapabilities(nav, true, ["stay.view_reservations"])).toEqual(["requests"]);
    expect(filterVenueModulesForCapabilities(nav, false, [])).toContain("rooms");
    expect(scopedStaffSeesRoomAvailability(true, ["stay.view_availability"])).toBe(true);
    expect(scopedStaffSeesRoomAvailability(false, ["stay.view_availability"])).toBe(false);
    expect(scopedStaffSeesRoomRequests(true, ["stay.create_reservations"])).toBe(true);
    expect(scopedStaffSeesRoomRequests(true, ["venue.view_bookings"])).toBe(false);
  });

  it("Availability & pricing: tabs only when the hotel sells more than rooms", () => {
    expect(sellsMoreThanRooms(hotel(), 0)).toBe(false);
    expect(sellsMoreThanRooms(hotel({ menu: true, room_service: true }), 0)).toBe(false);
    expect(sellsMoreThanRooms(hotel(), 1)).toBe(true);
    expect(sellsMoreThanRooms(hotel({ private_hire: true }), 0)).toBe(true);
    expect(sellsMoreThanRooms(hotel({ table_reservations: true }), 0)).toBe(true);

    const base = { sellsRooms: true, roomsAllowed: true, venueAllowed: true, sellsMoreThanRooms: true };
    expect(hotelAvailabilityView(base)).toBe("tabs");
    expect(hotelAvailabilityView({ ...base, sellsMoreThanRooms: false })).toBe("rooms");
    expect(hotelAvailabilityView({ ...base, venueAllowed: false })).toBe("rooms");
    expect(hotelAvailabilityView({ ...base, roomsAllowed: false })).toBe("venue");
    expect(hotelAvailabilityView({ ...base, sellsRooms: false })).toBe("venue");
  });

  it("Requests opens on Rooms only while a room request needs a response", () => {
    expect(defaultStayRequestsTab({ showRooms: true, showHire: true, roomRequestsNeedingResponse: 2 })).toBe("rooms");
    expect(defaultStayRequestsTab({ showRooms: true, showHire: true, roomRequestsNeedingResponse: 0 })).toBe("hire");
    expect(defaultStayRequestsTab({ showRooms: true, showHire: false, roomRequestsNeedingResponse: 0 })).toBe("rooms");
    expect(defaultStayRequestsTab({ showRooms: false, showHire: true, roomRequestsNeedingResponse: 3 })).toBe("hire");
  });
});

describe("#4691 room QR to-do", () => {
  const room = (over: Partial<QrSpot>): QrSpot => ({
    id: "s-1",
    brandId: "b",
    venueId: "hotel",
    kind: "room_unit",
    label: "Room 104",
    venueTableId: null,
    stayUnitId: "u-1",
    servingVenueId: "hotel",
    isActive: false,
    sortOrder: 0,
    ...over,
  } as QrSpot);

  it("a room serving its own hotel with room service on is live and needs nothing", () => {
    expect(spotNeedsServingChoice(room({ isActive: true }))).toBe(false);
  });

  it("a parked room with no room service yet is the to-do; one served elsewhere is not", () => {
    expect(spotNeedsServingChoice(room({ isActive: false }))).toBe(true);
    expect(spotNeedsServingChoice(room({ servingVenueId: "restaurant", isActive: true }))).toBe(false);
  });
});
