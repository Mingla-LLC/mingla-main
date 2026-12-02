/**
 * #4691 — which Requests tab a hotel opens on (pure; no React, no RN).
 *
 * Rooms first only while a room request needs a response; otherwise the hire
 * and offer requests keep their place. With one of the two hidden, the other.
 */

export type StayRequestsTab = "rooms" | "hire";

export function defaultStayRequestsTab(input: {
  showRooms: boolean;
  showHire: boolean;
  roomRequestsNeedingResponse: number;
}): StayRequestsTab {
  if (!input.showHire) return "rooms";
  if (!input.showRooms) return "hire";
  return input.roomRequestsNeedingResponse > 0 ? "rooms" : "hire";
}
