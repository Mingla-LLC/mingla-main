/**
 * #4691 — the hotel front desk's pure helpers (Today, Check-in and the Overview
 * tiles). Kept out of `todayModel.ts`, which venue cards on Home load eagerly,
 * so none of this lands in the boot chunk.
 */
import type {
  FrontDeskActionInput,
  FrontDeskFreeUnit,
  FrontDeskGuest,
  StayFrontDeskDay,
} from "../../../../services/stayFrontDeskService";

/** One stable key per room of a room line. */
export function frontDeskKey(g: Pick<FrontDeskGuest, "lineId" | "ordinal">): string {
  return `${g.lineId}:${g.ordinal}`;
}

export function nightsLabel(nights: number): string {
  return nights === 1 ? "1 night" : `${nights} nights`;
}

/** "Deluxe Double · 2 nights". */
export function frontDeskRowMeta(g: FrontDeskGuest): string {
  return `${g.offeringName} · ${nightsLabel(g.nights)}`;
}

export function frontDeskGuestName(g: FrontDeskGuest): string {
  return g.guestName ?? "Guest";
}

/** The room's name for buttons and toasts ("Room 104"; a bare number reads "Room 7"). */
export function roomLabel(unitName: string | null): string | null {
  if (unitName === null || unitName.trim().length === 0) return null;
  const name = unitName.trim();
  return /^\d/.test(name) ? `Room ${name}` : name;
}

/**
 * Today's arrivals: still expected (late arrivals stay listed until marked
 * no-show), then the rooms that checked in today, so the desk sees "Checked
 * in" with Undo instead of the row vanishing.
 */
export function arrivalsToday(day: StayFrontDeskDay): FrontDeskGuest[] {
  return [...day.arriving, ...day.inHouse.filter((g) => g.checkIn === day.localDate)];
}

/**
 * Rooms the desk can give this guest: the guest's room type, free tonight and
 * free through the guest's check-out (the nights the server's `assign` checks).
 * A room someone else holds from a later night (`freeThrough`) qualifies only
 * when that night is on or after the guest's check-out morning.
 */
export function freeUnitsFor(
  day: StayFrontDeskDay,
  guest: Pick<FrontDeskGuest, "offeringId" | "checkOut">,
): FrontDeskFreeUnit[] {
  return day.freeUnits.filter(
    (u) => u.offeringId === guest.offeringId && (u.freeThrough === null || u.freeThrough >= guest.checkOut),
  );
}

/** The no-show action for one arrival (frees the room for the rest of the stay). */
export function noShowInput(g: FrontDeskGuest): FrontDeskActionInput {
  return { action: "no_show", lineId: g.lineId, ordinal: g.ordinal, expectedVersion: g.version };
}

export const NO_SHOW_CONFIRM = "Mark as no-show? The room is freed for the rest of the stay.";

export function noShowSuccess(g: FrontDeskGuest): string {
  return `${frontDeskGuestName(g)} marked as a no-show`;
}

/** The four room tiles, in order (Today, Overview). */
export function frontDeskTiles(day: StayFrontDeskDay): Array<{ key: string; label: string; value: number; sub: string }> {
  const t = day.totals;
  return [
    { key: "arriving", label: "Arriving", value: t.arriving, sub: `Check-in from ${day.checkInTime}` },
    { key: "in-house", label: "In house", value: t.inHouse, sub: t.inHouse === 1 ? "1 room" : `${t.inHouse} rooms` },
    { key: "leaving", label: "Leaving", value: t.leaving, sub: `Check-out by ${day.checkOutTime}` },
    { key: "free", label: "Free tonight", value: t.freeTonight, sub: `of ${t.rooms} ${t.rooms === 1 ? "room" : "rooms"}` },
  ];
}

/** Check-in's search: name or booking reference, over arrivals and guests in house. */
export function searchFrontDesk(
  day: StayFrontDeskDay,
  query: string,
): { arriving: FrontDeskGuest[]; inHouse: FrontDeskGuest[] } {
  const needle = query.trim().toLowerCase();
  const hit = (g: FrontDeskGuest): boolean =>
    needle.length === 0 ||
    (g.guestName ?? "").toLowerCase().includes(needle) ||
    g.reference.toLowerCase().includes(needle) ||
    (g.unitName ?? "").toLowerCase() === needle;
  return { arriving: day.arriving.filter(hit), inHouse: day.inHouse.filter(hit) };
}
