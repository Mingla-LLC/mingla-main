/**
 * #4599 P9 — the Edit model for Ari's event and RSVP proposals.
 *
 * The editor shows an event the way the host thinks of it: a name, a day, a
 * start and an end time on the event's own clock ("Lagos time"), a place and
 * who can find it in the event screens' words. The stored args (UTC
 * `start_at` / `end_at`, the zone id, the visibility value) are read into that
 * model once, and written back only on Save, and then only for the fields the
 * host actually changed, so an untouched value is never rewritten.
 *
 * Pure (no React Native): every conversion is provable in a unit test. The
 * zone maths is offeringZoneClock's (already in the Host web boot payload).
 */

import { formatEventProposalWhen } from "./eventProposalDisplay";
import {
  wallClockInZone,
  zonedInstantIso,
  zoneTimeName,
} from "../../utils/offeringZoneClock";

/**
 * #4599: "private" → "Guest list only", the words the event screens use
 * (event/visibilityChoices.ts VISIBILITY_OPTIONS). Copied, not imported: a
 * module shared with the event step chunks is hoisted into the eager boot
 * chunk. issue_4599_live_confirm_card pins these equal to that file.
 */
export const ARI_VISIBILITY_WORDS: Readonly<Record<string, string>> = {
  public: "Anyone can find it",
  unlisted: "Only people with the link",
  private: "Guest list only",
};

export type AriEventVisibility = "public" | "unlisted" | "private";

export const ARI_VISIBILITY_ORDER: readonly AriEventVisibility[] = [
  "public",
  "unlisted",
  "private",
];

/** The proposals whose card and editor use this model. */
const EVENT_TOOLS = new Set(["create_event", "update_event", "create_rsvp"]);

export function isAriEventTool(toolName: string): boolean {
  return EVENT_TOOLS.has(toolName);
}

/** The host's view of the proposal. Dates are local `YYYY-MM-DD`, times `HH:mm`. */
export interface AriEventDraft {
  title: string;
  date: string;
  start: string;
  end: string;
  place: string;
  visibility: AriEventVisibility | null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isVisibility(value: unknown): value is AriEventVisibility {
  return value === "public" || value === "unlisted" || value === "private";
}

/** The arg that carries who can find it: RSVPs use `requested_visibility`. */
export function visibilityKey(toolName: string): "visibility" | "requested_visibility" {
  return toolName === "create_rsvp" ? "requested_visibility" : "visibility";
}

/** The device's zone, used only when the proposal names none. */
function deviceZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

/** The zone the event's times are read and written in. */
export function eventZone(args: Record<string, unknown>): string {
  return text(args.timezone) || deviceZone();
}

/** "Lagos time"; "your time" when the proposal names no zone. */
export function eventZoneWords(args: Record<string, unknown>): string {
  return text(args.timezone) ? zoneTimeName(text(args.timezone)) : "your time";
}

/** A multi-date event's dates are not one day and one time: no date row. */
export function hasSingleDate(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === "create_rsvp") return true;
  if (args.when_mode === "multi_date") return false;
  return !(Array.isArray(args.multi_dates) && args.multi_dates.length > 0 && !text(args.start_at));
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The local day and time of a stored instant, on the event's clock. */
function localParts(iso: string, zone: string): { date: string; time: string } | null {
  const wall = wallClockInZone(iso, zone);
  if (wall === null) return null;
  return {
    date: `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`,
    time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`,
  };
}

function hhmm(value: unknown): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(text(value));
  return match ? `${pad(Number(match[1]))}:${match[2]}` : "";
}

/** Read the stored args into the host's model. */
export function readEventDraft(
  toolName: string,
  args: Record<string, unknown>,
): AriEventDraft {
  const visibility = args[visibilityKey(toolName)];
  const base = {
    title: text(args.title),
    place: text(args.location_text),
    visibility: isVisibility(visibility) ? visibility : null,
  };
  if (toolName === "create_rsvp") {
    return {
      ...base,
      date: /^\d{4}-\d{2}-\d{2}$/.test(text(args.date)) ? text(args.date) : "",
      start: hhmm(args.doors_open),
      end: hhmm(args.ends_at),
    };
  }
  const zone = eventZone(args);
  const start = text(args.start_at) ? localParts(text(args.start_at), zone) : null;
  const end = text(args.end_at) ? localParts(text(args.end_at), zone) : null;
  return {
    ...base,
    date: start?.date ?? "",
    start: start?.time ?? "",
    end: end?.time ?? "",
  };
}

/** The day after a local `YYYY-MM-DD`. */
function nextDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/**
 * Write the host's changes back into the stored args. Only a field that
 * differs from `initial` is written; everything else is returned untouched.
 * An end time at or before the start time ends on the next day (a night
 * that runs past midnight).
 */
export function applyEventDraft(
  toolName: string,
  args: Record<string, unknown>,
  initial: AriEventDraft,
  next: AriEventDraft,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  if (next.title.trim() !== initial.title) out.title = next.title.trim();
  if (next.place.trim() !== initial.place) {
    if (next.place.trim()) out.location_text = next.place.trim();
    else delete out.location_text;
  }
  if (next.visibility !== initial.visibility && next.visibility !== null) {
    out[visibilityKey(toolName)] = next.visibility;
  }
  const dateChanged = next.date !== initial.date;
  const startChanged = next.start !== initial.start;
  const endChanged = next.end !== initial.end;
  if (toolName === "create_rsvp") {
    if (dateChanged && next.date) out.date = next.date;
    if (startChanged && next.start) out.doors_open = next.start;
    if (endChanged && next.end) out.ends_at = next.end;
    return out;
  }
  if (!next.date || !(dateChanged || startChanged || endChanged)) return out;
  const zone = eventZone(args);
  if ((dateChanged || startChanged) && next.start) {
    const startIso = zonedInstantIso(next.date, next.start, zone);
    if (startIso) out.start_at = startIso;
  }
  if ((dateChanged || startChanged || endChanged) && next.end) {
    const overnight = next.start !== "" && next.end <= next.start;
    const endIso = zonedInstantIso(overnight ? nextDay(next.date) : next.date, next.end, zone);
    if (endIso) out.end_at = endIso;
  }
  return out;
}

/** True when two arg objects hold the same values (order of keys ignored). */
export function sameArgs(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (left[key] === undefined && right[key] === undefined) continue;
    if (!sameArgs(left[key], right[key])) return false;
  }
  return true;
}

/** "Wed, Dec 30, 2026" for a local day with no time yet. */
function dayOnly(date: string): string | null {
  const [y, m, d] = date.split("-").map(Number);
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return null;
  }
}

/** The compact confirm card's facts, in order: when, where, who can see it. */
export interface AriEventFacts {
  when: string | null;
  where: string | null;
  visibility: AriEventVisibility | null;
  admission: string | null;
  description: string | null;
}

/**
 * #4599 compact card — the event card's facts, every one through a formatter
 * (local date and time, the visibility words), never a stored value.
 */
export function eventProposalFacts(
  toolName: string,
  args: Record<string, unknown>,
): AriEventFacts {
  let when: string | null = null;
  if (toolName === "create_rsvp") {
    const draft = readEventDraft(toolName, args);
    const zone = eventZone(args);
    const start = draft.date ? zonedInstantIso(draft.date, draft.start || null, zone) : null;
    const end = draft.date && draft.end
      ? zonedInstantIso(
        draft.start && draft.end <= draft.start ? nextDay(draft.date) : draft.date,
        draft.end,
        zone,
      )
      : null;
    when = draft.start
      ? formatEventProposalWhen(start, end, text(args.timezone) || undefined)
      : draft.date
      ? dayOnly(draft.date)
      : null;
  } else {
    when = formatEventProposalWhen(args.start_at, args.end_at, args.timezone);
  }
  const visibility = args[visibilityKey(toolName)];
  let admission: string | null = null;
  if (Array.isArray(args.tickets)) {
    const capacity = args.tickets.reduce<number>((total, raw) => {
      if (typeof raw !== "object" || raw === null) return total;
      const value = (raw as Record<string, unknown>).capacity;
      return typeof value === "number" && Number.isInteger(value) ? total + value : total;
    }, 0);
    if (capacity > 0) {
      const allFree = args.tickets.every(
        (raw) =>
          typeof raw === "object" && raw !== null &&
          (raw as Record<string, unknown>).isFree === true,
      );
      admission = `${capacity} guests${allFree ? " · Free" : ""}`;
    }
  } else if (typeof args.capacity === "number" && Number.isInteger(args.capacity) && args.capacity > 0) {
    admission = `${args.capacity} guests`;
  }
  return {
    when,
    where: text(args.location_text) || null,
    visibility: isVisibility(visibility) ? visibility : null,
    admission,
    description: text(args.description) || null,
  };
}
