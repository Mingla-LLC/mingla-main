/**
 * issue #4677 C — the ONE event phase owner for Host surfaces.
 *
 * Before this, Host decided LIVE with a window of 4h before the start to 24h
 * after the start and never read the end time, so an event that ended at 4am
 * still said LIVE until 11pm. This pure function replaces that window.
 *
 * Rules (first match wins):
 *   cancelled operator status            → "cancelled"
 *   draft                                → "draft"
 *   ended operator status / endedAt set  → "ended"
 *   any occurrence running now           → "happening_now"
 *     (running = doors-open, or start when there is no doors time, up to
 *     but not including the end; a hard cut at the end)
 *   any occurrence still to come         → "upcoming"
 *     (`betweenDates` is true when an earlier date already finished:
 *     the UI reads "UPCOMING · NEXT DATE")
 *   occurrences exist, all finished      → "ended"
 *   no usable occurrence                 → "upcoming" (absence of data is
 *     never read as LIVE or ENDED)
 *
 * issue #3281 — a cancelled occurrence never runs and is never "next": the
 * rules above read only the live ones (a cancelled night that is happening now
 * is not LIVE, and a cancelled next night does not drive the pill). When every
 * occurrence is cancelled: "upcoming" with `noLiveDates` until the last of
 * them would have ended (no active date, so no surface shows a cancelled
 * night's time), then "ended". Never "happening_now".
 *
 * Missing end time: the occurrence runs until the end of its local day in the
 * event's time zone (UTC when the zone is missing or unknown).
 *
 * SQL parity: with no doors time and a valid end, the phase equals
 * `issue_3426_offering_schedule`'s section (happening_now / upcoming / past →
 * ended): running is `start <= now < end`, upcoming is `start > now`. The
 * fixtures in `__tests__/issue_4677_event_phase.test.ts` pin this.
 *
 * Pure: no React, no app imports, no implicit clock (nowMs is required).
 */

export type EventPhase =
  | "draft"
  | "upcoming"
  | "happening_now"
  | "ended"
  | "cancelled";

export type EventPhaseOperatorStatus =
  | "draft"
  | "scheduled"
  | "live"
  | "ended"
  | "cancelled";

export interface EventPhaseOccurrence {
  /** ISO 8601 instant with an offset. */
  startAt: string | null | undefined;
  /** ISO 8601 instant; null/missing means "until the end of that local day". */
  endAt?: string | null;
  /** Optional doors-open instant; LIVE starts here when present. */
  doorsOpenAt?: string | null;
  /** issue #3281 — a cancelled date: it never runs and is never next. */
  cancelled?: boolean;
}

export interface EventPhaseInput {
  operatorStatus: EventPhaseOperatorStatus | string | null | undefined;
  /** Operator "End sales" / ended marker; any non-empty value ends the event. */
  endedAt: string | null | undefined;
  occurrences: ReadonlyArray<EventPhaseOccurrence>;
  /** IANA zone used only for the missing-end rule. */
  timezone: string | null | undefined;
  nowMs: number;
}

export interface EventPhaseDetail {
  phase: EventPhase;
  /** True when upcoming because a later date remains after an earlier one ended. */
  betweenDates: boolean;
  /** Start (doors when present) of the running or next occurrence, epoch ms. */
  activeStartMs: number | null;
  /** End of the running or next occurrence (resolved), epoch ms. */
  activeEndMs: number | null;
  /**
   * issue #3281 — every date is cancelled, so nothing will happen. Set only
   * with phase "upcoming" (before the last cancelled date would have ended).
   */
  noLiveDates: boolean;
}

const parseMs = (value: string | null | undefined): number | null => {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

const safeZone = (timezone: string | null | undefined): string => {
  if (typeof timezone !== "string" || timezone.length === 0) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return "UTC";
  }
};

/** Wall-clock (in `zone`) minus the UTC instant, in ms. */
const zoneOffsetMs = (instantMs: number, zone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const get = (type: string): number => {
    for (const p of parts) if (p.type === type) return Number(p.value);
    return 0;
  };
  const wallAsUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return wallAsUtc - Math.floor(instantMs / 1000) * 1000;
};

/**
 * The first instant of the local day AFTER the day containing `instantMs`
 * in `timezone` — i.e. the end of that local day.
 */
export const endOfLocalDayMs = (
  instantMs: number,
  timezone: string | null | undefined,
): number => {
  const zone = safeZone(timezone);
  const offset = zoneOffsetMs(instantMs, zone);
  const wall = new Date(instantMs + offset);
  const nextMidnightWall = Date.UTC(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate() + 1,
  );
  // Re-anchor once for a DST change between the start and midnight.
  let candidate = nextMidnightWall - offset;
  const offset2 = zoneOffsetMs(candidate, zone);
  if (offset2 !== offset) candidate = nextMidnightWall - offset2;
  return candidate;
};

interface ResolvedWindow {
  liveStartMs: number;
  endMs: number;
}

const resolveWindow = (
  occurrence: EventPhaseOccurrence,
  timezone: string | null | undefined,
): ResolvedWindow | null => {
  const startMs = parseMs(occurrence.startAt);
  if (startMs === null) return null;
  const doorsMs = parseMs(occurrence.doorsOpenAt ?? null);
  const liveStartMs = doorsMs !== null && doorsMs <= startMs ? doorsMs : startMs;
  const rawEndMs = parseMs(occurrence.endAt ?? null);
  const endMs =
    rawEndMs !== null && rawEndMs > startMs
      ? rawEndMs
      : endOfLocalDayMs(startMs, timezone);
  return { liveStartMs, endMs };
};

/**
 * issue #3281 — the windows the phase reads: the live ones, or, when every
 * date is cancelled, none (`allCancelledEndMs` is then when the last of them
 * would have ended).
 */
const phaseWindows = (
  input: Pick<EventPhaseInput, "occurrences" | "timezone">,
): { live: ResolvedWindow[]; allCancelledEndMs: number | null } => {
  const live: ResolvedWindow[] = [];
  let cancelledEndMs: number | null = null;
  for (const o of input.occurrences) {
    const w = resolveWindow(o, input.timezone);
    if (w === null) continue;
    if (o.cancelled !== true) live.push(w);
    else if (cancelledEndMs === null || w.endMs > cancelledEndMs) cancelledEndMs = w.endMs;
  }
  live.sort((a, b) => a.liveStartMs - b.liveStartMs);
  return { live, allCancelledEndMs: live.length === 0 ? cancelledEndMs : null };
};

const detail = (
  phase: EventPhase,
  betweenDates = false,
  window: ResolvedWindow | null = null,
): EventPhaseDetail => ({
  phase,
  betweenDates,
  activeStartMs: window?.liveStartMs ?? null,
  activeEndMs: window?.endMs ?? null,
  noLiveDates: false,
});

export const resolveEventPhaseDetail = (
  input: EventPhaseInput,
): EventPhaseDetail => {
  const status = input.operatorStatus;
  if (status === "cancelled") return detail("cancelled");
  if (status === "draft") return detail("draft");
  if (status === "ended") return detail("ended");
  if (typeof input.endedAt === "string" && input.endedAt.trim().length > 0) {
    return detail("ended");
  }
  const now = input.nowMs;
  const { live: windows, allCancelledEndMs } = phaseWindows(input);
  if (allCancelledEndMs !== null && Number.isFinite(now)) {
    return now < allCancelledEndMs
      ? { ...detail("upcoming"), noLiveDates: true }
      : detail("ended");
  }
  if (windows.length === 0 || !Number.isFinite(now)) return detail("upcoming");

  const running = windows.find((w) => w.liveStartMs <= now && now < w.endMs);
  if (running !== undefined) return detail("happening_now", false, running);

  const next = windows.find((w) => w.liveStartMs > now);
  if (next !== undefined) {
    const anyFinished = windows.some((w) => w.endMs <= now);
    return detail("upcoming", anyFinished, next);
  }
  return detail("ended");
};

export const resolveEventPhase = (input: EventPhaseInput): EventPhase =>
  resolveEventPhaseDetail(input).phase;

/**
 * Milliseconds until the phase can next change (the next doors/start or end
 * boundary), clamped to [1s, 24.8 days]; null when nothing time-based is left.
 */
export const nextEventPhaseBoundaryDelayMs = (
  input: EventPhaseInput,
): number | null => {
  const phase = resolveEventPhase(input);
  if (phase !== "upcoming" && phase !== "happening_now") return null;
  const now = input.nowMs;
  let nearest: number | null = null;
  // issue #3281 — a cancelled date's edges change nothing; with every date
  // cancelled the one edge left is when the last would have ended.
  const { live, allCancelledEndMs } = phaseWindows(input);
  const edges =
    allCancelledEndMs !== null
      ? [allCancelledEndMs]
      : live.flatMap((w) => [w.liveStartMs, w.endMs]);
  for (const edge of edges) {
    if (edge > now && (nearest === null || edge < nearest)) nearest = edge;
  }
  return nearest === null
    ? null
    : Math.min(2_147_483_000, Math.max(1_000, nearest - now));
};

/** UI label for the Host status pill. */
export const eventPhasePillLabel = (
  d: Pick<EventPhaseDetail, "phase" | "betweenDates">,
): "LIVE" | "UPCOMING" | "UPCOMING · NEXT DATE" | "ENDED" | "CANCELLED" | "DRAFT" => {
  switch (d.phase) {
    case "happening_now":
      return "LIVE";
    case "upcoming":
      return d.betweenDates ? "UPCOMING · NEXT DATE" : "UPCOMING";
    case "ended":
      return "ENDED";
    case "cancelled":
      return "CANCELLED";
    case "draft":
      return "DRAFT";
    default: {
      const never: never = d.phase;
      return never;
    }
  }
};
