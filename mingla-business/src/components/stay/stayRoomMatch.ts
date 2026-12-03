/**
 * #4691 — the Host app's copy of the room search rule (front desk, Requests,
 * Rooms, the room editor and the QR codes sheet).
 *
 * WHY A COPY. The rule's home is `packages/brand-rendering/stayRoomSearch.ts`
 * (the guest page and the staff "Add reservation" list use it from the
 * StayGuestBooking chunk). On Host web, a module that two lazy chunks share is
 * hoisted into the eager `__common` chunk every visitor downloads (#3493 boot
 * gate): importing that one file from the venue host screens as well put the
 * whole matcher (2.7 KB) in the boot payload. This copy lives only in the
 * venue host screens chunk. `roomSearch.issue4691.test.ts` runs the same cases
 * through both copies, so they can never drift apart: change both together.
 *
 *  - Case and accents are ignored; anything that is not a letter or a digit
 *    separates words ("Suite-3" reads as "suite 3").
 *  - Every typed word must match.
 *  - A number matches the START of the room's first number: "10" finds Room
 *    101 to 109, "104" finds Room 104 (and never Room 1104).
 *  - A word matches the start of any word of the name, or anywhere inside it.
 *  - Ranked: the exact room first, then natural order (Room 2 before Room 10).
 */
import type { StayRoomSearchUnit } from "@mingla/brand-rendering/stayRoomSearch";

export type { StayRoomSearchUnit };

/** Lowercase, accents stripped, every non letter/digit run is one space. */
export function normalizeRoomSearch(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The typed words, normalised. An empty or blank query has none. */
export function roomSearchTokens(query: string | null | undefined): string[] {
  const n = normalizeRoomSearch(query);
  return n.length === 0 ? [] : n.split(" ");
}

const DIGITS = /^\d+$/;

/** The first run of digits in a name ("Room 104" -> "104"), or "". */
export function firstRoomNumber(name: string | null | undefined): string {
  const hit = /\d+/.exec(String(name ?? ""));
  return hit === null ? "" : hit[0];
}

function tokenMatchesName(token: string, normalized: string, words: readonly string[], number: string): boolean {
  if (DIGITS.test(token)) return number.length > 0 && number.startsWith(token);
  return words.some((w) => w.startsWith(token)) || normalized.includes(token);
}

/** True when every typed word matches the room's name (an empty query matches all). */
export function roomNameMatches(name: string | null | undefined, query: string | null | undefined): boolean {
  const tokens = roomSearchTokens(query);
  if (tokens.length === 0) return true;
  const normalized = normalizeRoomSearch(name);
  if (normalized.length === 0) return false;
  const words = normalized.split(" ");
  const number = firstRoomNumber(name);
  return tokens.every((t) => tokenMatchesName(t, normalized, words, number));
}

/**
 * The room the query names exactly: "104" is Room 104 (its number is exactly
 * 104), "suite 3" is Suite 3 (the whole name).
 */
export function isExactRoomMatch(name: string | null | undefined, query: string | null | undefined): boolean {
  const q = normalizeRoomSearch(query);
  if (q.length === 0) return false;
  if (normalizeRoomSearch(name) === q) return true;
  return DIGITS.test(q) && firstRoomNumber(name) === q;
}

/** Natural order: digit runs compare as numbers ("Room 2" < "Room 10"). */
export function compareRoomNames(a: string, b: string): number {
  const ca = normalizeRoomSearch(a).match(/\d+|\D+/g) ?? [];
  const cb = normalizeRoomSearch(b).match(/\d+|\D+/g) ?? [];
  const n = Math.min(ca.length, cb.length);
  for (let i = 0; i < n; i += 1) {
    const x = ca[i] as string;
    const y = cb[i] as string;
    if (x === y) continue;
    if (DIGITS.test(x) && DIGITS.test(y)) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      // "007" vs "7": shorter first, so the order is still total.
      return x.length - y.length;
    }
    return x < y ? -1 : 1;
  }
  if (ca.length !== cb.length) return ca.length - cb.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The rooms that match, the exact room first, then natural order. Works on
 * names or on any row (pass how to read its name).
 */
export function rankRoomMatches<T = string>(
  items: readonly T[],
  query: string | null | undefined,
  nameOf: (item: T) => string = (item) => String(item),
): T[] {
  const hits = items.filter((item) => roomNameMatches(nameOf(item), query));
  return hits.sort((a, b) => {
    const ea = isExactRoomMatch(nameOf(a), query) ? 0 : 1;
    const eb = isExactRoomMatch(nameOf(b), query) ? 0 : 1;
    if (ea !== eb) return ea - eb;
    return compareRoomNames(nameOf(a), nameOf(b));
  });
}

/**
 * A room type (the guest's or staff's room list): every typed word appears in
 * its name, summary or amenities. Partial words count ("bath" finds Bathtub).
 */
export function roomTypeMatches(
  text: string | readonly (string | null | undefined)[],
  query: string | null | undefined,
): boolean {
  const tokens = roomSearchTokens(query);
  if (tokens.length === 0) return true;
  const haystack = normalizeRoomSearch(typeof text === "string" ? text : text.filter(Boolean).join(" "));
  return tokens.every((t) => haystack.includes(t));
}

/** "Room 104" for a bare number, the name as typed otherwise. */
export function stayRoomDisplayName(name: string): string {
  const trimmed = name.trim();
  return /^\d/.test(trimmed) ? `Room ${trimmed}` : trimmed;
}

/** Why a room can't be picked, in plain words. */
export function stayRoomBusyLine(unit: StayRoomSearchUnit): string {
  const room = stayRoomDisplayName(unit.name);
  if (unit.reason === "out_of_service") return `${room} is out of service.`;
  if (unit.reason === "in_house") {
    return unit.guestName !== null ? `${unit.guestName} is in ${room}.` : `A guest is in ${room}.`;
  }
  return unit.guestName !== null ? `${room} is booked by ${unit.guestName}.` : `${room} is booked for these nights.`;
}
