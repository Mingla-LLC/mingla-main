/**
 * Issue #4969 (items 6 + 7) — ONE verdict for "has this offering ended?".
 *
 * MINGLA-INVARIANT: I-4969-ONE-ENDED-RULE | issue #4969 | every client reader
 * (Explorer deck, Likes, Calendar, experience + event pages, buyer web /exp/)
 * decides "ended" through this adapter over `resolveEventAcquisitionState`,
 * from the END of the last active date, the same rule the server uses
 * (`event_dates.status = 'active' AND end_at > now()` in the deck RPC and
 * ticket-checkout-create). Enforced by
 * `__tests__/issue_4969_offering_currency.test.ts` (parity table) and the
 * source scans in each app.
 *
 * Pure and import-light (one relative `.ts` import) so the Deno unit lane and
 * every app (Metro, react-native-web) load it the same way. Props/data only
 * (I-MOR-0827-PACKAGE-ISOLATION).
 *
 * Rules:
 *  - END time throughout. A date that has started but not ended is current
 *    (mid-class bookings still sell, as the server allows).
 *  - A date with a start but no end counts as ending start + 6 h
 *    (`OFFERING_ASSUMED_LENGTH_MS`, the one copy of that constant).
 *  - Only active dates count when a date carries a status.
 *  - A recurring offering read from a SNAPSHOT (deck card, saved card) is
 *    never ended from dates alone: it can always grow another date and the
 *    snapshot cannot know. A fresh detail fetch is authoritative.
 *  - No usable date at all is `unavailable`, which is NOT ended (absence of
 *    data is not evidence of an ending; never fabricate).
 */

import {
  nextEventAcquisitionBoundaryDelayMs,
  resolveEventAcquisitionState,
  type EventAcquisitionInput,
  type EventAcquisitionOperatorStatus,
  type EventAcquisitionState,
} from "./eventAcquisitionLifecycle.ts";

/** A date with no published end counts as over this long after it starts. */
export const OFFERING_ASSUMED_LENGTH_MS = 6 * 60 * 60 * 1000;

export interface OfferingOccurrenceFacts {
  id?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  /** `event_dates.status`; anything but "active" (or absent) is skipped. */
  status?: string | null;
}

/**
 * Everything any surface knows about an offering's schedule. Every field is
 * optional: deck cards, saved cards, detail payloads and buyer-web rows each
 * carry a different subset, and the adapter takes the fullest picture.
 */
export interface OfferingCurrencyFacts {
  /** Operator listing status (`events.status`). */
  status?: string | null;
  /** Operator "ended at" (`events.ended_at`), when the host ended it by hand. */
  endedAt?: string | null;
  isRecurring?: boolean | null;
  /** The fullest occurrence list known (fresh detail: every date). */
  occurrences?: ReadonlyArray<OfferingOccurrenceFacts> | null;
  /** Card snapshots call the same list `upcomingOccurrences`. */
  upcomingOccurrences?: ReadonlyArray<OfferingOccurrenceFacts> | null;
  masterDateUtc?: string | null;
  masterEndAtUtc?: string | null;
  nextStartAtUtc?: string | null;
  nextEndAtUtc?: string | null;
}

/**
 * Where the facts came from. `snapshot` = a cached card (deck, Likes,
 * Calendar); `fresh` = a detail fetch from the server just now.
 */
export type OfferingFactsSource = "snapshot" | "fresh";

const EXPLICIT_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;

const parseIsoMs = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || !EXPLICIT_OFFSET.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
};

const operatorStatusOf = (
  status: string | null | undefined,
): EventAcquisitionOperatorStatus => {
  switch (status) {
    case "cancelled":
      return "cancelled";
    case "ended":
      return "ended";
    case "live":
      return "live";
    default:
      return "scheduled";
  }
};

interface Window {
  id: string;
  startMs: number;
  endMs: number;
}

const windowOf = (
  id: string,
  startAt: unknown,
  endAt: unknown,
): Window | null => {
  const startMs = parseIsoMs(startAt);
  const endMs = parseIsoMs(endAt);
  if (endMs !== null) {
    // A start after the end is bad data; keep the end, start one ms before.
    const start = startMs !== null && startMs < endMs ? startMs : endMs - 1;
    return { id, startMs: start, endMs };
  }
  if (startMs !== null) {
    return { id, startMs, endMs: startMs + OFFERING_ASSUMED_LENGTH_MS };
  }
  return null;
};

const isActiveOccurrence = (occ: OfferingOccurrenceFacts): boolean =>
  occ.status === undefined || occ.status === null || occ.status === "active";

/** Every date window the facts know about (active dates only). */
const knownWindows = (facts: OfferingCurrencyFacts): Window[] => {
  const windows: Window[] = [];
  const seen = new Set<string>();
  const push = (w: Window | null) => {
    if (w === null) return;
    let id = w.id;
    let n = 1;
    while (seen.has(id)) id = `${w.id}#${n++}`;
    seen.add(id);
    windows.push({ ...w, id });
  };
  const lists = [facts.occurrences, facts.upcomingOccurrences];
  lists.forEach((list, listIndex) => {
    if (!Array.isArray(list)) return;
    list.forEach((occ, i) => {
      if (!occ || typeof occ !== "object" || !isActiveOccurrence(occ)) return;
      const id =
        typeof occ.id === "string" && occ.id.trim().length > 0
          ? occ.id.trim()
          : `occurrence-${listIndex}-${i}`;
      push(windowOf(id, occ.startAt, occ.endAt));
    });
  });
  push(windowOf("master", facts.masterDateUtc, facts.masterEndAtUtc));
  push(windowOf("next", facts.nextStartAtUtc, facts.nextEndAtUtc));
  return windows;
};

/**
 * The shared resolver's input for any offering. The terminal is the END of
 * the latest known active date (occurrences, master, next), so a multi-date
 * offering whose first date passed is still current.
 */
export const acquisitionInputFromOffering = (
  facts: OfferingCurrencyFacts,
): EventAcquisitionInput => {
  const windows = knownWindows(facts);
  const endedAt =
    typeof facts.endedAt === "string" && parseIsoMs(facts.endedAt) !== null
      ? facts.endedAt
      : null;
  return {
    operatorStatus: operatorStatusOf(facts.status),
    operatorEndedAtUtc: endedAt,
    terminalSource:
      windows.length > 0
        ? {
            kind: "occurrences",
            value: windows.map((w) => ({
              id: w.id,
              startAt: new Date(w.startMs).toISOString(),
              endAt: new Date(w.endMs).toISOString(),
            })),
          }
        : { kind: "single_end", endAtUtc: null },
  };
};

/**
 * The shared acquisition state for an offering, with the snapshot rule for
 * recurring offerings applied. Feed this to `computeOfferingVariant` /
 * `resolveOfferingCta` as `acquisitionState`.
 */
export const offeringAcquisitionState = (
  facts: OfferingCurrencyFacts,
  nowMs: number,
  source: OfferingFactsSource,
): EventAcquisitionState => {
  const state = resolveEventAcquisitionState(
    acquisitionInputFromOffering(facts),
    nowMs,
  );
  if (
    source === "snapshot" &&
    facts.isRecurring === true &&
    state.kind === "ended" &&
    state.reason === "master_end"
  ) {
    return { kind: "current" };
  }
  return state;
};

/** THE ended verdict. `unavailable` (no dates known) and `cancelled` are not ended. */
export const isOfferingEnded = (
  facts: OfferingCurrencyFacts,
  nowMs: number,
  source: OfferingFactsSource = "snapshot",
): boolean => offeringAcquisitionState(facts, nowMs, source).kind === "ended";

/**
 * Whether one date can still be booked: active and not yet ended (END-based,
 * so a class that has started but not finished is still bookable).
 */
export const isOccurrenceBookable = (
  occ: OfferingOccurrenceFacts,
  nowMs: number,
): boolean => {
  if (!isActiveOccurrence(occ)) return false;
  const w = windowOf("one", occ.startAt, occ.endAt);
  return w !== null && w.endMs > nowMs;
};

/**
 * Milliseconds until the first of these offerings ends (so a screen can
 * re-check exactly then), or null when none has a future end.
 */
export const nextOfferingEndDelayMs = (
  offerings: ReadonlyArray<OfferingCurrencyFacts>,
  nowMs: number,
): number | null =>
  nextEventAcquisitionBoundaryDelayMs(
    offerings.map(acquisitionInputFromOffering),
    nowMs,
  );

/**
 * The END of the latest known active date (ISO, UTC), or null when no date is
 * known. The ended line ("This has ended · <day>, <time>") reads it.
 */
export const offeringTerminalEndAtUtc = (
  facts: OfferingCurrencyFacts,
): string | null => {
  let latest: number | null = null;
  for (const w of knownWindows(facts)) {
    if (latest === null || w.endMs > latest) latest = w.endMs;
  }
  return latest === null ? null : new Date(latest).toISOString();
};

/** The latest known active date as { startAtUtc, endAtUtc } (the ended row's line), or null. */
export const offeringTerminalWindow = (
  facts: OfferingCurrencyFacts,
): { startAtUtc: string; endAtUtc: string } | null => {
  let latest: Window | null = null;
  for (const w of knownWindows(facts)) {
    if (latest === null || w.endMs > latest.endMs) latest = w;
  }
  return latest === null
    ? null
    : { startAtUtc: new Date(latest.startMs).toISOString(), endAtUtc: new Date(latest.endMs).toISOString() };
};
