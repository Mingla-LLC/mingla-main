import {
  nextEventAcquisitionBoundaryDelayMs,
  resolveEventAcquisitionState,
  type EventAcquisitionState,
} from "@mingla/offering-rendering/eventAcquisitionLifecycle";

/** What the server said when it refused a reply (rsvp_event_ended / rsvp_date_unavailable). */
export type ServerAcquisitionClosed = "ended" | "unavailable" | null;

export interface ExplorerRsvpDates {
  masterEndAtUtc?: string | null;
  nextEndAtUtc?: string | null;
}

const knownEnds = (dates: ExplorerRsvpDates): string[] =>
  [dates.masterEndAtUtc, dates.nextEndAtUtc].filter(
    (end): end is string => typeof end === "string" && end.trim().length > 0,
  );

/**
 * #4832 — whether Explorer's RSVP page may still take replies. Mirrors Host
 * web's PublicEventPage: the shared resolveEventAcquisitionState on the
 * event's end, overridden by the server's refusal. A past event shows the
 * closed notice instead of live Going / Maybe / Can't go.
 *
 * One difference, on purpose: a deck seed can lack an end time (older feeds,
 * venue mappings). Unknown is not "ended" here; the page stays open and the
 * server's refusal (onAcquisitionClosed) closes it if the event is over.
 */
export const explorerRsvpAcquisitionState = (
  dates: ExplorerRsvpDates,
  serverClosed: ServerAcquisitionClosed,
  nowMs: number,
  canonical?: EventAcquisitionState,
): EventAcquisitionState => {
  if (serverClosed === "ended") return { kind: "ended", reason: "master_end" };
  if (serverClosed === "unavailable") {
    return { kind: "unavailable", reason: "master_end_invalid" };
  }
  if (canonical !== undefined && (canonical.kind === "ended" || canonical.kind === "cancelled")) {
    return canonical;
  }
  let ended: EventAcquisitionState | null = null;
  for (const end of knownEnds(dates)) {
    const state = resolveEventAcquisitionState(
      { operatorStatus: "scheduled", operatorEndedAtUtc: null, masterEndAtUtc: end },
      nowMs,
    );
    // Any date still to come keeps the event open.
    if (state.kind === "current") return state;
    if (state.kind === "ended") ended = state;
  }
  return ended ?? { kind: "current" };
};

/** Milliseconds until the page should re-check (the next known end), or null. */
export const explorerRsvpAcquisitionRecheckMs = (
  dates: ExplorerRsvpDates,
  nowMs: number,
): number | null =>
  nextEventAcquisitionBoundaryDelayMs(
    knownEnds(dates).map((end) => ({
      operatorStatus: "scheduled" as const,
      operatorEndedAtUtc: null,
      masterEndAtUtc: end,
    })),
    nowMs,
  );
