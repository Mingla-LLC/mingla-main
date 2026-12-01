/**
 * #4691 — the hotel front desk: the day (`issue_4691_front_desk_day`) and one
 * action on one room of a room line (`issue_4691_front_desk_action`: assign,
 * check in, undo check-in, check out, no-show). Every action answers with the
 * refreshed day, which the hook writes straight into the cache.
 *
 * The JSON is the server's, not ours: it is read defensively (guest rows the
 * desk could not act on are dropped, never guessed), and a payload with no
 * day shape is refused as `front_desk_malformed`.
 */
import { supabase } from "./supabase";
import { arr, num, obj, str, strOrNull } from "./venueJsonRead";

export type FrontDeskStatus = "expected" | "in_house" | "checked_out" | "no_show";
export type FrontDeskAction = "assign" | "check_in" | "undo_check_in" | "check_out" | "no_show";

/** One room (ordinal) of a confirmed room line. */
export interface FrontDeskGuest {
  groupId: string;
  lineId: string;
  ordinal: number;
  reference: string;
  guestName: string | null;
  offeringId: string;
  offeringName: string;
  /** "YYYY-MM-DD" — the first night. */
  checkIn: string;
  /** "YYYY-MM-DD" — the morning the guest leaves. */
  checkOut: string;
  nights: number;
  guests: number;
  unitId: string | null;
  unitName: string | null;
  status: FrontDeskStatus;
  version: number;
}

export interface FrontDeskFreeUnit {
  unitId: string;
  name: string;
  offeringId: string;
  offeringName: string;
  /**
   * "YYYY-MM-DD" — the first later night someone else holds this room (it is
   * free for every night before it). null: nothing ahead takes it.
   */
  freeThrough: string | null;
}

export interface FrontDeskTotals {
  rooms: number;
  occupiedTonight: number;
  freeTonight: number;
  arriving: number;
  inHouse: number;
  leaving: number;
}

export interface StayFrontDeskDay {
  venueId: string;
  localDate: string;
  timezone: string;
  /** "15:00" */
  checkInTime: string;
  /** "11:00" */
  checkOutTime: string;
  totals: FrontDeskTotals;
  arriving: FrontDeskGuest[];
  inHouse: FrontDeskGuest[];
  leaving: FrontDeskGuest[];
  freeUnits: FrontDeskFreeUnit[];
}

export interface FrontDeskActionInput {
  action: FrontDeskAction;
  lineId: string;
  ordinal: number;
  unitId?: string | null;
  /** The row's `version` from the day read; a mismatch answers `stale_write`. */
  expectedVersion?: number | null;
}

/** Every refusal the two RPCs raise, plus the client's own. */
export const FRONT_DESK_ERROR_CODES = [
  "front_desk_forbidden",
  "front_desk_invalid_action",
  "front_desk_unit_invalid",
  "front_desk_line_not_found",
  "front_desk_invalid_state",
  "front_desk_unit_required",
  "front_desk_unit_taken",
  "front_desk_unit_previously_released",
  "stale_write",
  "front_desk_malformed",
  "network",
  "unknown",
] as const;
export type FrontDeskErrorCode = (typeof FRONT_DESK_ERROR_CODES)[number];

/** A front-desk refusal with its token kept for mapping (never shown raw). */
export class StayFrontDeskError extends Error {
  readonly code: FrontDeskErrorCode;
  constructor(code: FrontDeskErrorCode) {
    super(code);
    this.name = "StayFrontDeskError";
    this.code = code;
  }
}

const SERVER_CODES: readonly FrontDeskErrorCode[] = FRONT_DESK_ERROR_CODES.filter(
  (code) => code !== "front_desk_malformed" && code !== "network" && code !== "unknown",
);

/** Read the refusal token from a PostgREST error (the message carries it). */
export function toStayFrontDeskError(error: unknown): StayFrontDeskError {
  if (error instanceof StayFrontDeskError) return error;
  const o = obj(error);
  const raw = typeof o.message === "string" ? o.message : typeof error === "string" ? error : "";
  // Longest first, so `front_desk_unit_previously_released` never reads as a shorter token.
  const hit = [...SERVER_CODES]
    .sort((a, b) => b.length - a.length)
    .find((code) => raw.includes(code));
  if (hit !== undefined) return new StayFrontDeskError(hit);
  if (/failed to fetch|network|timed? ?out/i.test(raw)) return new StayFrontDeskError("network");
  return new StayFrontDeskError("unknown");
}

/** Plain words for every refusal (never the raw token). */
export function frontDeskErrorCopy(code: FrontDeskErrorCode): string {
  switch (code) {
    case "front_desk_forbidden":
      return "You don't have access to the front desk at this venue.";
    case "front_desk_invalid_action":
      return "That can't be done at the front desk. Refresh and try again.";
    case "front_desk_unit_invalid":
      return "That room isn't one of this room type's rooms. Pick another.";
    case "front_desk_line_not_found":
      return "We couldn't find that booking. It's been refreshed.";
    case "front_desk_invalid_state":
      return "This booking has already moved on. It's been refreshed.";
    case "front_desk_unit_required":
      return "Give this guest a room first.";
    case "front_desk_unit_taken":
      return "That room is taken that night. Pick another.";
    case "front_desk_unit_previously_released":
      return "This booking already gave that room up for these nights. Pick another room.";
    case "stale_write":
      return "Someone changed this booking. It's been refreshed.";
    case "front_desk_malformed":
      return "The front desk sent something we couldn't read. Try again.";
    case "network":
      return "Couldn't reach Mingla. Check your connection and try again.";
    default:
      return "That didn't go through. Try again.";
  }
}

/** True when the refusal means the screen is out of date (refetch it). */
export function frontDeskErrorRefetches(code: FrontDeskErrorCode): boolean {
  return code !== "network" && code !== "front_desk_forbidden";
}

const STATUSES: readonly FrontDeskStatus[] = ["expected", "in_house", "checked_out", "no_show"];

function parseGuest(v: unknown): FrontDeskGuest | null {
  const r = obj(v);
  const lineId = strOrNull(r.lineId);
  const ordinal = num(r.ordinal, Number.NaN);
  const status = str(r.status) as FrontDeskStatus;
  if (lineId === null || !Number.isInteger(ordinal) || ordinal < 1 || !STATUSES.includes(status)) {
    return null;
  }
  const guestName = strOrNull(r.guestName);
  return {
    groupId: str(r.groupId),
    lineId,
    ordinal,
    reference: str(r.reference),
    guestName: guestName !== null && guestName.trim().length > 0 ? guestName.trim() : null,
    offeringId: str(r.offeringId),
    offeringName: str(r.offeringName, "Room"),
    checkIn: str(r.checkIn),
    checkOut: str(r.checkOut),
    nights: Math.max(0, num(r.nights)),
    guests: Math.max(0, num(r.guests)),
    unitId: strOrNull(r.unitId),
    unitName: strOrNull(r.unitName),
    status,
    version: num(r.version, 1),
  };
}

function parseGuests(v: unknown): FrontDeskGuest[] {
  return arr(v)
    .map(parseGuest)
    .filter((g): g is FrontDeskGuest => g !== null);
}

function parseFreeUnit(v: unknown): FrontDeskFreeUnit | null {
  const r = obj(v);
  const unitId = strOrNull(r.unitId);
  const offeringId = strOrNull(r.offeringId);
  if (unitId === null || offeringId === null) return null;
  const through = strOrNull(r.freeThrough);
  return {
    unitId,
    name: str(r.name, "Room"),
    offeringId,
    offeringName: str(r.offeringName, "Room"),
    freeThrough: through !== null && /^\d{4}-\d{2}-\d{2}$/.test(through) ? through : null,
  };
}

/** The day as the server sent it; throws `front_desk_malformed` without a day shape. */
export function parseFrontDeskDay(raw: unknown): StayFrontDeskDay {
  const d = obj(raw);
  const venueId = strOrNull(d.venueId);
  const localDate = strOrNull(d.localDate);
  if (
    venueId === null ||
    localDate === null ||
    !Array.isArray(d.arriving) ||
    !Array.isArray(d.inHouse) ||
    !Array.isArray(d.leaving)
  ) {
    throw new StayFrontDeskError("front_desk_malformed");
  }
  const arriving = parseGuests(d.arriving);
  const inHouse = parseGuests(d.inHouse);
  const leaving = parseGuests(d.leaving);
  const t = obj(d.totals);
  const rooms = Math.max(0, num(t.rooms));
  const occupiedTonight = Math.max(0, num(t.occupiedTonight));
  return {
    venueId,
    localDate,
    timezone: str(d.timezone, "UTC"),
    checkInTime: str(d.checkInTime, "15:00"),
    checkOutTime: str(d.checkOutTime, "11:00"),
    totals: {
      rooms,
      occupiedTonight,
      freeTonight: Math.max(0, num(t.freeTonight, rooms - occupiedTonight)),
      arriving: Math.max(0, num(t.arriving, arriving.length)),
      inHouse: Math.max(0, num(t.inHouse, inHouse.length)),
      leaving: Math.max(0, num(t.leaving, leaving.length)),
    },
    arriving,
    inHouse,
    leaving,
    freeUnits: arr(d.freeUnits)
      .map(parseFreeUnit)
      .filter((u): u is FrontDeskFreeUnit => u !== null),
  };
}

export async function fetchFrontDeskDay(venueId: string, localDate: string | null): Promise<StayFrontDeskDay> {
  const { data, error } = await supabase.rpc("issue_4691_front_desk_day", {
    p_venue_id: venueId,
    p_local_date: localDate,
  });
  if (error !== null) throw toStayFrontDeskError(error);
  return parseFrontDeskDay(data);
}

export async function runFrontDeskAction(input: FrontDeskActionInput): Promise<StayFrontDeskDay> {
  const { data, error } = await supabase.rpc("issue_4691_front_desk_action", {
    p_action: input.action,
    p_line_id: input.lineId,
    p_ordinal: input.ordinal,
    p_unit_id: input.unitId ?? null,
    p_expected_version: input.expectedVersion ?? null,
  });
  if (error !== null) throw toStayFrontDeskError(error);
  return parseFrontDeskDay(data);
}
