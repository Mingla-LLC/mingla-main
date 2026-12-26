/**
 * eventLifecycle — Derive an event's UI lifecycle status (Cycle 13 extraction).
 *
 * Originally inline in `app/event/[id]/index.tsx:191-203`. Extracted to a
 * shared util in Cycle 13 so the new reconciliation route + Event Detail share
 * the same predicate (single source of truth per Const #2).
 *
 * Three sources fold into the canonical "past" status:
 *   - event.status === "cancelled" (Cycle 9b-1 cancel flow)
 *   - event.endedAt !== null (Cycle 9b-1 manual End sales)
 *   - the last date's end time has passed (issue #4677 C: the one phase
 *     owner `resolveEventPhase`; the old start+24h window is deleted)
 *
 * NOTE: `LiveEventStatus` enum has an "ended" value declared in liveEventStore
 * but client code never sets it — `endedAt: ISO` is used instead (D-CYCLE13-RECON-FOR-2
 * documents the dead-enum observation). This util reads `endedAt` directly.
 *
 * Per Cycle 13 SPEC §4.3.2 + Step 1 implementation order.
 */

import type { LiveEvent } from "../store/liveEventStore";
import {
  resolveEventAcquisitionState,
  type EventAcquisitionState,
  type EventTerminalSource,
} from "@mingla/offering-rendering/eventAcquisitionLifecycle";
import {
  resolveEventPhaseDetail,
  type EventPhaseDetail,
  type EventPhaseOccurrence,
} from "@mingla/offering-rendering/eventPhase";
import {
  computeEndsAtUtcWithSmartInfer,
  computeMasterStartAtUtc,
  localWallClockToUtcInstant,
} from "./eventDateMath";
import { shownMultiDateIndex } from "./eventDateDisplay";
import { computeActiveDates } from "./scheduleDateExpansion";

export type EventLifecycleStatus = "live" | "upcoming" | "past" | "cancelled";

const wallTime = (hhmm: string | null | undefined): string => {
  const t = hhmm ?? "00:00";
  return /^\d{2}:\d{2}$/.test(t) ? `${t}:00` : t;
};

/**
 * issue #4677 C — every date of a LiveEvent as UTC occurrences, for the one
 * phase owner (`resolveEventPhase` in @mingla/offering-rendering).
 *
 *   single      → master start (doors) and master end (server value, else
 *                 smart-infer; null when the host set no end time)
 *   multi_date  → each entry's start/end in the event zone; a cancelled
 *                 entry carries `cancelled` (issue #3281: it never runs and is
 *                 never next). Entries are never dropped, so index i here is
 *                 index i of `multiDates`.
 *   recurring   → each expanded date with the event's doors/end times
 *
 * A single or recurring date is `cancelled` when its day is in
 * `cancelledDays` (bundle 7e). A recurring event whose rule is missing falls
 * back to one date here and is never marked: one cancelled date is not the
 * whole series.
 *
 * A missing end stays null on purpose: the phase function then keeps the
 * date LIVE until the end of that local day.
 */
export const liveEventPhaseOccurrences = (
  event: LiveEvent,
): EventPhaseOccurrence[] => {
  const tz = event.timezone || "UTC";
  if (
    event.whenMode === "multi_date" &&
    Array.isArray(event.multiDates) &&
    event.multiDates.length > 0
  ) {
    return event.multiDates.map((m) => ({
      startAt: localWallClockToUtcInstant(
        `${m.date}T${wallTime(m.startTime)}`,
        tz,
      ),
      endAt:
        m.endTime && m.endTime.length > 0
          ? computeEndsAtUtcWithSmartInfer(m.date, m.startTime, m.endTime, tz)
          : null,
      cancelled: m.cancelled,
    }));
  }
  if (
    event.whenMode === "recurring" &&
    event.date !== null &&
    event.recurrenceRule !== null
  ) {
    const dates = computeActiveDates({
      whenMode: "recurring",
      date: event.date,
      recurrenceRule: event.recurrenceRule,
      multiDates: null,
    });
    if (dates.length > 0) {
      return dates.map((d) => ({
        startAt: localWallClockToUtcInstant(
          `${d}T${wallTime(event.doorsOpen)}`,
          tz,
        ),
        endAt: computeEndsAtUtcWithSmartInfer(
          d,
          event.doorsOpen,
          event.endsAt,
          tz,
        ),
        cancelled: event.cancelledDays?.includes(d),
      }));
    }
  }
  const directEnd = event.masterEndAtUtc;
  return [
    {
      startAt: computeMasterStartAtUtc(event),
      endAt:
        typeof directEnd === "string" && directEnd.length > 0
          ? directEnd
          : computeEndsAtUtcWithSmartInfer(
              event.date,
              event.doorsOpen,
              event.endsAt,
              event.timezone,
            ),
      cancelled:
        event.whenMode === "single" &&
        event.date !== null &&
        event.cancelledDays?.includes(event.date),
    },
  ];
};

/**
 * issue #4677 C — the phase of a LiveEvent (with the between-dates flag the
 * pills read as "UPCOMING · NEXT DATE"). The ONLY time-based LIVE decision on
 * Host: the old "4h before start to 24h after start" window is gone.
 */
export const deriveEventPhase = (
  event: LiveEvent,
  nowMs: number = Date.now(),
): EventPhaseDetail =>
  resolveEventPhaseDetail({
    operatorStatus: event.status,
    endedAt: event.endedAt,
    occurrences: liveEventPhaseOccurrences(event),
    timezone: event.timezone,
    nowMs,
  });

/**
 * #4677 rework (P3) — the event with its running or NEXT date first, for the
 * one-line date displays (Hub card). Between dates of a multi-date or
 * recurring event the card read the first, already-past date under an
 * "UPCOMING · NEXT DATE" pill. Single dates, ended and cancelled events, and
 * events already on their first date come back unchanged.
 */
export const withActiveDateFirst = (event: LiveEvent, nowMs: number = Date.now()): LiveEvent => {
  const { activeStartMs } = deriveEventPhase(event, nowMs);
  if (activeStartMs === null || event.whenMode === "single") return event;
  const occurrences = liveEventPhaseOccurrences(event);
  // issue #3281 — the active date is a live one, never a cancelled date at
  // the same time.
  const i = occurrences.findIndex(
    (o) => !o.cancelled && Date.parse(o.startAt ?? "") === activeStartMs,
  );
  if (i <= 0) return event;
  if (event.whenMode === "multi_date") {
    const list = event.multiDates ?? [];
    // issue #3281 — a cancelled next date gives way to the next live one. `i`
    // indexes the whole list, which lines up with the occurrences above.
    const k = shownMultiDateIndex(list, i);
    return { ...event, multiDates: [list[k]!, ...list.filter((_, j) => j !== k)] };
  }
  const date = computeActiveDates({
    whenMode: "recurring",
    date: event.date,
    recurrenceRule: event.recurrenceRule,
    multiDates: null,
  })[i];
  return date === undefined
    ? event
    : {
        ...event,
        date,
        masterStartAtUtc: occurrences[i]!.startAt ?? null,
        masterEndAtUtc: occurrences[i]!.endAt ?? null,
      };
};

const toLifecycle = (detail: EventPhaseDetail): EventLifecycleStatus => {
  switch (detail.phase) {
    case "happening_now":
      return "live";
    case "ended":
      return "past";
    case "cancelled":
      return "cancelled";
    case "upcoming":
      // issue #3281 (bundle 2) — every date cancelled: nothing is coming, so
      // it is never "upcoming" (Hub tab, brand summary, guest invites). It
      // buckets with an operator-cancelled event; the pills still say
      // "DATES CANCELLED" from the phase's own flag.
      return detail.noLiveDates ? "cancelled" : "upcoming";
    case "draft":
      return "upcoming";
    default: {
      const never: never = detail.phase;
      return never;
    }
  }
};

/**
 * Maps a LiveEvent to its UI lifecycle bucket (live / upcoming / past /
 * cancelled). issue #4677 C: LIVE runs from doors (or start) to the end time
 * and stops there; between dates of a multi-date event it is "upcoming".
 *
 * NEVER derive a start from `event.date` directly (a date-only string);
 * the occurrences come from `liveEventPhaseOccurrences`, which is
 * timezone-aware. Enforced by the `forbid-new-Date-on-date-only-string`
 * strict-grep CI gate (`.github/workflows/strict-grep-mingla-business.yml`).
 */
export const deriveLiveStatus = (
  event: LiveEvent,
  nowMs: number = Date.now(),
): EventLifecycleStatus => toLifecycle(deriveEventPhase(event, nowMs));

/**
 * issue #4677 C — lifecycle for a projected row that carries only one
 * start/end window (Recent index rows). Same phase owner; reads the end.
 */
export const deriveLiveStatusFromWindow = (
  row: {
    status: string | null;
    endedAt: string | null;
    startsAt: string | null;
    endsAt: string | null;
    timezone?: string | null;
  },
  nowMs: number = Date.now(),
): EventLifecycleStatus =>
  toLifecycle(
    resolveEventPhaseDetail({
      operatorStatus: row.status,
      endedAt: row.endedAt,
      occurrences:
        row.startsAt === null ? [] : [{ startAt: row.startsAt, endAt: row.endsAt }],
      timezone: row.timezone ?? null,
      nowMs,
    }),
  );

/**
 * Single-source-of-truth past check. Returns true iff the event is genuinely
 * over: cancelled, operator-ended (endedAt set), OR master end_at has passed.
 *
 * Use when the caller only needs the past gate (e.g., "hide ticket-purchase
 * CTA", "filter into Past tab"). Pair with `deriveLiveStatus` when the caller
 * needs the full live/upcoming/past trichotomy.
 *
 * Replaces the local copies at:
 *   - mingla-business/app/(tabs)/hub/events.tsx (Past pill via deriveLiveStatus)
 *   - mingla-business/app/checkout/[eventId]/index.tsx (computeIsPast)
 *   - mingla-business/src/components/brand/PublicBrandPage.tsx (Past tab memo)
 *
 * NEVER pass `event.date` directly here — it is a date-only string and
 * cannot represent the event's wall-clock end time. Use
 * `computeMasterEndAtUtc(event)` from `./eventDateMath` to derive the
 * UTC ISO instant. Enforced by strict-grep CI gate
 * `.github/scripts/strict-grep/i-event-lifecycle-single-helper.mjs`.
 *
 * Established by ORCH-0850 [End-not-start parity systemic]. Enforces
 * I-PROPOSED-EVENT-LIFECYCLE-SINGLE-HELPER + I-PROPOSED-LIVE-STATUS-UTC-INPUT.
 */
export type EventCheckoutLifecycleGate =
  | { kind: "current" }
  | {
      kind: "closed";
      acquisitionState: Extract<
        EventAcquisitionState,
        { kind: "ended" | "cancelled" }
      >;
    }
  | {
      kind: "unavailable";
      acquisitionState: Extract<EventAcquisitionState, { kind: "unavailable" }>;
    };

export const resolveEventCheckoutLifecycleGate = (
  event: LiveEvent,
  terminalSource: EventTerminalSource,
  nowMs: number = Date.now(),
): EventCheckoutLifecycleGate => {
  const acquisitionState = resolveEventAcquisitionState(
    {
      operatorStatus:
        event.status === "cancelled"
          ? "cancelled"
          : event.status === "ended"
            ? "ended"
            : event.status === "live"
              ? "live"
              : "scheduled",
      operatorEndedAtUtc: event.endedAt,
      terminalSource,
    },
    nowMs,
  );
  if (acquisitionState.kind === "current") return { kind: "current" };
  if (acquisitionState.kind === "unavailable") {
    return { kind: "unavailable", acquisitionState };
  }
  return { kind: "closed", acquisitionState };
};

export const isEventPast = (
  event: LiveEvent,
  masterEndAtUtc: string | null,
  nowMs: number = Date.now(),
): boolean => {
  const gate = resolveEventCheckoutLifecycleGate(
    event,
    { kind: "single_end", endAtUtc: masterEndAtUtc },
    nowMs,
  );
  return gate.kind === "closed";
};
