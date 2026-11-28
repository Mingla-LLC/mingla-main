import type { AriActivityEvent } from "./ariTurnService";
import type { AriPaceV1 } from "./agentChatService";

export const ARI_REAL_STEP_MIN_DWELL_MS = 1_200;
export const ARI_PACE_FALLBACK: AriPaceV1 = {
  v: 1,
  tier: "standard",
  first_word_floor_ms: 5_700,
  short_floor_ms: 2_000,
};

export function ariTextReleaseDelay(args: {
  sentAtMs: number;
  nowMs: number;
  pace?: AriPaceV1 | null;
  hasCheckedWork: boolean;
  stopped?: boolean;
}): number {
  if (args.stopped) return 0;
  const pace = args.pace ?? ARI_PACE_FALLBACK;
  const floor = args.hasCheckedWork
    ? pace.first_word_floor_ms
    : pace.short_floor_ms;
  return Math.max(0, Math.floor(floor - (args.nowMs - args.sentAtMs)));
}

/** Real server steps dwell briefly; terminal/legacy events never wait. */
export function ariActivityTransitionDelay(args: {
  current: AriActivityEvent | null;
  next: AriActivityEvent | null;
  currentShownAtMs: number;
  nowMs: number;
  minDwellMs?: number;
  sameTurn?: boolean;
}): number {
  if (args.sameTurn === false) return 0;
  if (!args.current?.detail || !args.next?.detail) return 0;
  if (args.current.id === args.next.id) return 0;
  return Math.max(
    0,
    (args.minDwellMs ?? ARI_REAL_STEP_MIN_DWELL_MS) -
      (args.nowMs - args.currentShownAtMs),
  );
}

/** Keep the final real step mounted for its full dwell before answer reveal. */
export function ariActivityQueueDrainDelay(args: {
  current: AriActivityEvent | null;
  currentShownAtMs: number;
  nowMs: number;
  terminal: boolean;
  minDwellMs?: number;
}): number | null {
  if (!args.terminal) return null;
  if (!args.current?.detail) return 0;
  return Math.max(
    0,
    (args.minDwellMs ?? ARI_REAL_STEP_MIN_DWELL_MS) -
      (args.nowMs - args.currentShownAtMs),
  );
}

/** Advance exactly one durable step; later arrivals cannot replace the next. */
export function nextAriActivityEvent(
  events: readonly AriActivityEvent[],
  current: AriActivityEvent | null,
): AriActivityEvent | null {
  if (events.length === 0) return null;
  if (!current) return events[0];
  const currentIndex = events.findIndex((event) => event.id === current.id);
  return currentIndex >= 0 ? (events[currentIndex + 1] ?? null) : events[0];
}
