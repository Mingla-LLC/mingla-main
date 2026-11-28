// Issue #4637 Amendment A1 — server-owned display pacing.

export const ARI_PACE_LEGACY_HOLD_KEY = "ari_pace_legacy_hold";
export const ARI_PACE_DEFAULT_FIRST_WORD_MS = 5_700;
export const ARI_PACE_DEFAULT_SHORT_MS = 2_000;

export interface AriPaceV1 {
  v: 1;
  tier: string;
  first_word_floor_ms: number;
  short_floor_ms: number;
}

export type AriPaceTurnKind =
  | "answer"
  | "short"
  | "failure"
  | "rate_limit"
  | "offline"
  | "stop"
  | "confirm"
  | "superseded";

function floor(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 &&
      value <= 30_000
    ? Math.floor(value)
    : fallback;
}

export function resolveAriPace(config: unknown): AriPaceV1 {
  const row = config && typeof config === "object" && !Array.isArray(config)
    ? config as Record<string, unknown>
    : {};
  const nested = row.pace && typeof row.pace === "object" &&
      !Array.isArray(row.pace)
    ? row.pace as Record<string, unknown>
    : row;
  return {
    v: 1,
    tier: typeof nested.tier === "string" && nested.tier.trim()
      ? nested.tier.trim().slice(0, 32)
      : "standard",
    first_word_floor_ms: floor(
      nested.first_word_floor_ms,
      ARI_PACE_DEFAULT_FIRST_WORD_MS,
    ),
    short_floor_ms: floor(
      nested.short_floor_ms,
      ARI_PACE_DEFAULT_SHORT_MS,
    ),
  };
}

export function ariPaceFloorMs(
  pace: AriPaceV1,
  kind: AriPaceTurnKind,
): number {
  if (
    kind === "failure" || kind === "rate_limit" || kind === "offline" ||
    kind === "stop" || kind === "confirm" || kind === "superseded"
  ) return 0;
  return kind === "answer" ? pace.first_word_floor_ms : pace.short_floor_ms;
}

export function ariPaceTurnKind(args: {
  hasCheckedWork: boolean;
  classification?: string | null;
}): AriPaceTurnKind {
  const classification = args.classification?.toLowerCase() ?? "";
  if (
    classification.includes("failure") ||
    classification === "failed" ||
    classification.endsWith("_failed")
  ) return "failure";
  if (classification.includes("rate_limit")) return "rate_limit";
  if (classification.includes("offline")) return "offline";
  if (classification.includes("stop")) return "stop";
  if (classification.includes("confirm")) return "confirm";
  if (classification.includes("supersed")) return "superseded";
  return args.hasCheckedWork ? "answer" : "short";
}

export function ariPaceDelayMs(args: {
  startedAtMs: number;
  nowMs: number;
  floorMs: number;
}): number {
  return Math.max(
    0,
    Math.floor(args.floorMs - (args.nowMs - args.startedAtMs)),
  );
}

export async function holdAriLegacyJson(args: {
  startedAtMs: number;
  floorMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<number> {
  const now = args.now ?? Date.now;
  const delay = ariPaceDelayMs({
    startedAtMs: args.startedAtMs,
    nowMs: now(),
    floorMs: args.floorMs,
  });
  if (delay > 0) {
    await (args.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(
        delay,
      );
  }
  return delay;
}
