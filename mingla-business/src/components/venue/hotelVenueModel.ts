/**
 * #4691 — hotel-only rules for the venue shell. They live here, not in
 * `venueModules.ts` / `venueCapabilityGate.ts` (which the venue route and the
 * access hook load eagerly), so the boot chunk does not carry them.
 */
import type { VenueCapability } from "../../services/brandInvitationsService";
import type { VenueFeatureSet } from "../../types/venueFeatures";
import { BOOKING_FEATURES, featureOn } from "./venueModules";

/**
 * #4691 — a venue that sells rooms also sells something else (a space, or
 * another booking feature). A hotel that sells only rooms shows Availability &
 * pricing as its Rooms view alone, with no tabs.
 */
export function sellsMoreThanRooms(features: VenueFeatureSet, activeSpaceCount: number): boolean {
  return (
    activeSpaceCount > 0 ||
    BOOKING_FEATURES.some((key) => featureOn(features, key)) ||
    featureOn(features, "table_reservations") ||
    featureOn(features, "memberships") ||
    featureOn(features, "guest_list")
  );
}

/**
 * #4691 — what Availability & pricing shows:
 *  - "venue": the venue's hours, special days and table times (as before);
 *  - "rooms": room availability and prices only;
 *  - "tabs": both, as "Rooms" and "Spaces and offers".
 * `roomsAllowed`: an owner or admin, or staff with stay.view_availability.
 * `venueAllowed`: an owner or admin, or staff who manage offers or tables.
 */
export function hotelAvailabilityView(input: {
  sellsRooms: boolean;
  roomsAllowed: boolean;
  venueAllowed: boolean;
  sellsMoreThanRooms: boolean;
}): "venue" | "rooms" | "tabs" {
  if (!input.sellsRooms || !input.roomsAllowed) return "venue";
  if (!input.venueAllowed || !input.sellsMoreThanRooms) return "rooms";
  return "tabs";
}

/** #4691 — scoped staff who see room availability (the staff read of the Rooms tab). */
export function scopedStaffSeesRoomAvailability(
  scoped: boolean,
  capabilities: readonly VenueCapability[],
): boolean {
  return scoped && capabilities.includes("stay.view_availability");
}

/** #4691 — scoped staff who see room reservations (Requests › Rooms). */
export function scopedStaffSeesRoomRequests(
  scoped: boolean,
  capabilities: readonly VenueCapability[],
): boolean {
  return (
    scoped &&
    (capabilities.includes("stay.view_reservations") ||
      capabilities.includes("stay.create_reservations") ||
      capabilities.includes("stay.manage_reservations"))
  );
}
