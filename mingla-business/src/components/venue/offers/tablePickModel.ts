/**
 * #4490 P5-3 — the guest's party range and waitlist words as pure data
 * (unit-tested):
 *  - the party size range (the venue's partyMax, up to 100; #3729 D-8: up to
 *    the venue's group cap when Pick a table is on; above it a big-party
 *    request when the venue allows one);
 *  - the waitlist and notify-me copy, and every waitlist refusal in words.
 * The table words, money lines, group rules and table refusals moved to the
 * shared owner @mingla/brand-rendering/venueFloor/guestTables (#3729).
 */
import { tableGuestErrorCopy } from "@mingla/brand-rendering/venueFloor/guestTableCopy";

import type { GuestWaitlistEntry } from "../../../services/venueTableGuestService";

import { DEFAULT_PARTY_MAX } from "./tablesFlow";

export { DEFAULT_PARTY_MAX };
export const ABSOLUTE_PARTY_MAX = 100;

export interface PartyRange {
  /** The stepper's top. */
  max: number;
  /** The biggest party a table (or joined pair) seats online. */
  tableMax: number;
  /** #3729 D-8 — the biggest party a guest can book by picking several tables (= tableMax when off). */
  groupMax: number;
  bigPartyAllowed: boolean;
}

export function partyRange(
  tables: { partyMax: number | null; groupPartyMax?: number | null; largePartyRequest: boolean | null } | null,
): PartyRange {
  const tableMax = tables?.partyMax != null && tables.partyMax > 0 ? Math.min(ABSOLUTE_PARTY_MAX, tables.partyMax) : DEFAULT_PARTY_MAX;
  const groupMax = Math.max(tableMax, Math.min(ABSOLUTE_PARTY_MAX, tables?.groupPartyMax ?? 0));
  const bigPartyAllowed = tables?.largePartyRequest === true;
  return { max: bigPartyAllowed ? ABSOLUTE_PARTY_MAX : groupMax, tableMax, groupMax, bigPartyAllowed };
}

export function isBigParty(party: number, range: PartyRange): boolean {
  return range.bigPartyAllowed && party > range.groupMax;
}

/** #3729 D-8 — no single table or pair seats the party: the guest picks a group of tables. */
export function needsTableGroup(party: number, range: PartyRange): boolean {
  return party > range.tableMax && party <= range.groupMax;
}

/** "Up to 8", "Up to 8 online · bigger groups ask". */
export function partyDetail(range: PartyRange): string {
  return range.bigPartyAllowed ? `Up to ${range.groupMax} online · bigger groups ask` : `Up to ${range.groupMax}`;
}

/** Plain words for every waitlist refusal (table refusals: the shared table copy). */
export function waitlistGuestErrorCopy(code: string): string | null {
  switch (code) {
    case "waitlist_invalid":
    case "waitlist_date_invalid":
      return "Check the day and times, then try again.";
    case "waitlist_guest_invalid":
      return "Add your name, and an email or a phone number we can reach you on.";
    case "waitlist_party_too_large":
      return "That party is bigger than the venue seats. Contact the venue directly.";
    case "waitlist_closed":
      return "The venue isn't taking waitlist sign-ups online right now.";
    case "waitlist_already_joined":
      return "You're already on this waitlist for that day. Check the link we sent you.";
    case "waitlist_not_found":
      return "We couldn't find this waitlist place. It may have ended, or the link is incomplete.";
    case "waitlist_token_required":
      return "Open this page from the link we sent you.";
    case "rate_limited":
      return "That's a lot of tries in a short time. Wait a few minutes, then try again.";
    default:
      return tableGuestErrorCopy(code);
  }
}

/** The waitlist page's headline and line. */
export function waitlistStateCopy(
  entry: GuestWaitlistEntry,
  clock: (iso: string) => string,
  today: string | null = null,
): { title: string; body: string } {
  const venue = entry.venue.name;
  switch (entry.status) {
    case "notified":
      return {
        title: "A table is ready",
        body:
          entry.offeredSlotAt !== null
            ? `${venue} has a table for you at ${clock(entry.offeredSlotAt)}. Book it now before someone else does.`
            : entry.desiredDate !== null && today !== null && entry.desiredDate > today
              ? `${venue} has a table for you on ${dayWords(entry.desiredDate)}. Book it now before someone else does.`
              : `${venue} is ready for you. Head to the host stand and give your name.`,
      };
    case "seated":
      return { title: "You're seated", body: `Enjoy ${venue}.` };
    case "left":
    case "lost":
      return { title: "You left the waitlist", body: `${venue} won't contact you about this one.` };
    case "expired":
      return { title: "This waitlist place ended", body: "The time passed. Join again if you'd still like a table." };
    case "waiting":
    default: {
      const range = entry.desiredFrom !== null && entry.desiredTo !== null ? ` between ${entry.desiredFrom.slice(0, 5)} and ${entry.desiredTo.slice(0, 5)}` : "";
      return {
        title: entry.position !== null ? `You're number ${entry.position}` : "You're on the waitlist",
        body: `We'll tell you as soon as a table for ${entry.partySize} opens${range}.${entry.quotedWaitMinutes !== null ? ` About ${entry.quotedWaitMinutes} minutes.` : ""}`,
      };
    }
  }
}

/** Notify-me ranges: start and end chips from the day's slot labels ("19:00"…). */
export function windowChoices(slotLabels: readonly string[]): string[] {
  const set = new Set<string>();
  for (const l of slotLabels) {
    const m = /^(\d{1,2}):(\d{2})/.exec(l);
    if (m !== null) set.add(`${m[1]?.padStart(2, "0")}:${m[2]}`);
  }
  return [...set].sort();
}

export { tablesBlockChangesFlow } from "./tablesFlow";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Tue 24 Nov" for a YYYY-MM-DD day. */
export function dayWords(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const at = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return `${WD[at.getUTCDay()]} ${at.getUTCDate()} ${MO[at.getUTCMonth()]}`;
}

/** Notify-me range to start with: around the first full time, else the evening. */
export function defaultNotifyRange(times: readonly string[], fullTimes: readonly string[]): { from: string | null; to: string | null } {
  if (times.length < 2) return { from: times[0] ?? null, to: null };
  const anchor = fullTimes[0] ?? times.find((t) => t >= "19:00") ?? times[0] ?? null;
  const i = Math.max(0, times.indexOf(anchor ?? ""));
  const from = times[Math.min(i, times.length - 2)] ?? null;
  const to = times[Math.min(i + 4, times.length - 1)] ?? null;
  return { from, to };
}
