/**
 * #4691 — the search box above the Requests list: a guest's name, a booking
 * code (any part of it, "e273"), the guest's email or phone, or a room the
 * booking holds when the row carries its room names. Every typed word must
 * match. Kept out of the list module so it is testable without a renderer.
 */
import {
  normalizeRoomSearch,
  roomNameMatches,
  roomSearchTokens,
  stayRoomDisplayName,
} from "@mingla/brand-rendering/stayRoomSearch";

import type { StayStaffReservationSummary } from "../../types/stayReservation";

/** Room names the row may carry (`roomNames` / `unitNames`); none today on most rows. */
function rowRoomNames(group: StayStaffReservationSummary): string[] {
  const r = group as unknown as { roomNames?: unknown; unitNames?: unknown };
  const raw = Array.isArray(r.roomNames) ? r.roomNames : Array.isArray(r.unitNames) ? r.unitNames : [];
  return raw.filter((n): n is string => typeof n === "string" && n.trim().length > 0).map(stayRoomDisplayName);
}

export function matchStayReservation(group: StayStaffReservationSummary, query: string): boolean {
  const tokens = roomSearchTokens(query);
  if (tokens.length === 0) return true;
  const nameWords = normalizeRoomSearch(group.guest.name).split(" ").filter(Boolean);
  const code = normalizeRoomSearch(group.publicReference).replace(/ /g, "");
  const contact = normalizeRoomSearch(`${group.guest.email ?? ""} ${group.guest.phone ?? ""}`).replace(/ /g, "");
  const rooms = rowRoomNames(group);
  return tokens.every(
    (t) =>
      nameWords.some((w) => w.startsWith(t)) ||
      code.includes(t) ||
      (t.length >= 3 && contact.includes(t)) ||
      rooms.some((room) => roomNameMatches(room, t)),
  );
}

export function searchStayReservations(
  groups: readonly StayStaffReservationSummary[],
  query: string,
): StayStaffReservationSummary[] {
  return groups.filter((g) => matchStayReservation(g, query));
}
