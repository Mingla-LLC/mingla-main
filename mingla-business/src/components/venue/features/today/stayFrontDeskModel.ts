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
import {
  isExactRoomMatch,
  normalizeRoomSearch,
  rankRoomMatches,
  roomNameMatches,
  roomSearchTokens,
} from "@mingla/brand-rendering/stayRoomSearch";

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

export type FrontDeskMatchWhy = "Name" | "Code" | "Room";

/** Why one guest matches the check-in search, or null when it does not. */
export function frontDeskMatchWhy(g: FrontDeskGuest, query: string): FrontDeskMatchWhy | null {
  const tokens = roomSearchTokens(query);
  if (tokens.length === 0) return null;
  const nameWords = normalizeRoomSearch(g.guestName).split(" ").filter(Boolean);
  const code = normalizeRoomSearch(g.reference).replace(/ /g, "");
  const room = roomLabel(g.unitName);
  const whys = tokens.map((t): FrontDeskMatchWhy | null => {
    if (room !== null && roomNameMatches(room, t)) return "Room";
    if (!/^\d+$/.test(t) && nameWords.some((w) => w.startsWith(t))) return "Name";
    if (code.includes(t)) return "Code";
    return null;
  });
  if (whys.some((w) => w === null)) return null;
  return whys[0] ?? null;
}

/**
 * Check-in's search: a guest's name, a booking code (any part of it) or a room
 * ("104", "suite 3", "10" finds Room 101 to 109), over arrivals and guests in
 * house. Each hit says why it matched (`why`, keyed by `frontDeskKey`).
 */
export function searchFrontDesk(
  day: StayFrontDeskDay,
  query: string,
): { arriving: FrontDeskGuest[]; inHouse: FrontDeskGuest[]; why: Record<string, FrontDeskMatchWhy> } {
  const why: Record<string, FrontDeskMatchWhy> = {};
  if (roomSearchTokens(query).length === 0) {
    return { arriving: day.arriving, inHouse: day.inHouse, why };
  }
  const hit = (g: FrontDeskGuest): boolean => {
    const w = frontDeskMatchWhy(g, query);
    if (w === null) return false;
    why[frontDeskKey(g)] = w;
    return true;
  };
  return { arriving: day.arriving.filter(hit), inHouse: day.inHouse.filter(hit), why };
}

/**
 * Give a room: the guest's free rooms that match, the exact room first, then
 * natural order. `taken` names the room the query is exactly, when that room
 * is not free for this guest (so the sheet can say who has it instead of the
 * room just going missing).
 */
export function searchGiveRoom<T extends { unitId: string; name: string }>(
  free: readonly FrontDeskFreeUnit[],
  query: string,
  busy: readonly T[] = [],
): { units: FrontDeskFreeUnit[]; taken: T | null } {
  const units = rankRoomMatches(free, query, (u) => roomLabel(u.name) ?? u.name);
  const q = normalizeRoomSearch(query);
  if (q.length === 0) return { units, taken: null };
  const freeIds = new Set(free.map((u) => u.unitId));
  const taken =
    busy.find((u) => !freeIds.has(u.unitId) && isExactRoomMatch(roomLabel(u.name) ?? u.name, query)) ?? null;
  return { units, taken };
}

/** "3 of 18 free rooms match" / "18 free rooms for these nights". */
export function giveRoomCountLine(shown: number, total: number, searching: boolean): string {
  if (searching) return `${shown} of ${total} free ${total === 1 ? "room matches" : "rooms match"}`;
  return total === 1 ? "1 free room for these nights" : `${total} free rooms for these nights`;
}
