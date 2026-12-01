/**
 * #4599 — pure rules for one Ari turn (design contract §1.1, §1.2, §5.2, §5.3).
 *
 * An Ari turn is one vertical unit: header row (orb + live step, later the
 * "Checked N things · Ns" trail), trail detail, body, action row and next
 * prompts. Everything here is plain data in and plain data out, so the
 * thread's rules can be tested without mounting the thread.
 */

import type {
  AgentMessage,
  AriWorkTrailV1,
} from "../../services/agentChatService";
import type {
  AriActivityEvent,
  AriActivityEventType,
} from "../../services/ariTurnService";
import { ariThread } from "../../constants/designSystem";
import { activityLabelForEvent } from "./ariActivityLabel";

/** Exact copy from the design contract (§1.2, §5.2, §5.7, §9.1). */
export const ARI_TURN_COPY = {
  sending: "Sending…",
  accepted: "Reading your question",
  quiet: "Still on it, this one needs a few lookups.",
  noWord: "No word from Ari yet",
  longWaitTitle: "Taking longer than usual",
  longWaitBody: "Big questions need more lookups. I'll keep going.",
  keepWaiting: "Keep waiting",
  stop: "Stop",
  stoppedBeforeText: "Stopped. Nothing was changed.",
  askAgain: "Ask again",
  askSomethingElse: "Ask something else",
  noReplyTitle: "No reply from Ari",
  noReplyBody:
    "Ari didn't get an answer back in time. Your message is safe, and nothing was changed.",
  tryAgain: "Try again",
  answering: "Ari is answering",
  composerHint: "Ari is working. You can type your next message.",
  feedbackThanks: "Thanks, this helps Ari improve.",
} as const;

// ───────────────────────────── persisted trail ─────────────────────────────

const OUTCOMES = new Set(["ok", "empty", "failed"]);

/**
 * The durable work trail on a committed answer. #4599: a 0-step trail is
 * valid (the header then reads "Answered in Ns"), so empty `steps` passes.
 */
export function parseAriWorkTrail(value: unknown): AriWorkTrailV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.v !== 1 ||
    !Array.isArray(row.steps) ||
    row.steps.length > 8 ||
    typeof row.checked_count !== "number" ||
    !Number.isInteger(row.checked_count) ||
    row.checked_count < 0 ||
    typeof row.elapsed_ms !== "number" ||
    !Number.isFinite(row.elapsed_ms) ||
    row.elapsed_ms < 0
  )
    return null;
  const steps = row.steps.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const step = entry as Record<string, unknown>;
    if (
      typeof step.label_key !== "string" ||
      typeof step.label !== "string" ||
      !step.label.trim() ||
      step.label.length > 80 ||
      !OUTCOMES.has(String(step.outcome))
    )
      return [];
    return [
      {
        label_key: step.label_key,
        label: step.label.trim(),
        outcome: step.outcome as "ok" | "empty" | "failed",
      },
    ];
  });
  if (steps.length !== row.steps.length) return null;
  return {
    v: 1,
    steps,
    checked_count: row.checked_count,
    elapsed_ms: Math.floor(row.elapsed_ms),
  };
}

export function ariWorkTrailElapsedMs(args: {
  ownerCreatedAt?: string | null;
  assistantCreatedAt?: string | null;
  fallbackMs: number;
}): number {
  const owner = Date.parse(args.ownerCreatedAt ?? "");
  const assistant = Date.parse(args.assistantCreatedAt ?? "");
  return Number.isFinite(owner) &&
    Number.isFinite(assistant) &&
    assistant >= owner
    ? assistant - owner
    : Math.max(0, args.fallbackMs);
}

// ───────────────────────────── live steps ─────────────────────────────────

/** §5.3 — "read.question" and "finalize" never count as checked things. */
const UNCOUNTED_LABEL_KEYS = new Set(["reading_message", "writing_answer"]);

/** Event types that mean a lookup is running (orb `read`, §5.1). */
const READ_EVENT_TYPES: ReadonlySet<AriActivityEventType> = new Set([
  "attachments_processing_started",
  "research_started",
  "verification_started",
  "workspace_read_started",
]);

/** The step's display label: client copy, no trailing ellipsis. */
export function ariStepLabel(event: AriActivityEvent | null): string | null {
  if (!event) return null;
  const label = activityLabelForEvent(event.event_type, event.detail);
  return label ? label.replace(/…$/, "") : null;
}

export function ariStepIsCounted(event: AriActivityEvent): boolean {
  return (
    event.detail?.v === 1 && !UNCOUNTED_LABEL_KEYS.has(event.detail.label_key)
  );
}

export function ariStepIsLookup(event: AriActivityEvent | null): boolean {
  return !!event && READ_EVENT_TYPES.has(event.event_type);
}

export interface AriStepRow {
  id: string;
  label: string;
  failed: boolean;
}

/** Finished steps while working: every displayed step before the live one. */
export function ariFinishedSteps(
  events: readonly AriActivityEvent[],
  displayed: AriActivityEvent | null,
): AriStepRow[] {
  if (!displayed) return [];
  const index = events.findIndex((event) => event.id === displayed.id);
  const finished = index < 0 ? [] : events.slice(0, index);
  return finished.flatMap((event) => {
    const label = ariStepLabel(event);
    return label
      ? [{ id: event.id, label, failed: event.detail?.outcome === "failed" }]
      : [];
  });
}

/** §5.3 — at most two finished rows show; older ones fold into "+N earlier". */
export function ariVisibleStepRows(rows: readonly AriStepRow[]): {
  earlier: number;
  rows: AriStepRow[];
} {
  return rows.length <= 2
    ? { earlier: 0, rows: [...rows] }
    : { earlier: rows.length - 2, rows: rows.slice(-2) };
}

// ───────────────────────────── header line ─────────────────────────────────

export function ariElapsedSeconds(ms: number): number {
  return Math.max(1, Math.round(ms / 1_000));
}

/** §5.2 done — "Checked N things · Ns", or "Answered in Ns" with 0 steps. */
export function ariTrailLine(count: number, seconds: number): string {
  if (count <= 0) return `Answered in ${seconds}s`;
  return `Checked ${count} ${count === 1 ? "thing" : "things"} · ${seconds}s`;
}

/** §7 — the trail button's spoken label. */
export function ariTrailAccessibilityLabel(
  count: number,
  seconds: number,
  expanded: boolean,
): string {
  const unit = seconds === 1 ? "second" : "seconds";
  if (count <= 0) return `Answered in ${seconds} ${unit}`;
  return `Checked ${count} ${count === 1 ? "thing" : "things"} in ${seconds} ${unit}. ${expanded ? "Hide steps" : "Show steps"}`;
}

// ───────────────────────────── waiting clock ───────────────────────────────

export interface AriWaitPhase {
  /** 5 s with no new event: "Still on it…". */
  quiet: boolean;
  /** Seconds since send once 10 s have passed, else null. */
  elapsedSeconds: number | null;
  /** 15 s since the LAST event (A1.2): the long-wait card. */
  longWait: boolean;
  /** 20 s with no event at all: orb dims, "No word from Ari yet". */
  noWord: boolean;
  /** 45 s since send with no completion: "No reply from Ari". */
  timedOut: boolean;
}

/**
 * §1.2 + A1.2. The quiet line, long-wait card and no-word state count from the
 * last REAL event, so a paced hold on an early answer never trips them; the
 * seconds counter and the hard timeout count from send.
 */
export function ariWaitPhase(args: {
  nowMs: number;
  sentAtMs: number;
  lastEventAtMs: number;
  longWaitDismissedAtMs?: number | null;
}): AriWaitPhase {
  const sinceSend = Math.max(0, args.nowMs - args.sentAtMs);
  const quietFrom = Math.max(
    args.lastEventAtMs,
    args.longWaitDismissedAtMs ?? 0,
  );
  const sinceEvent = Math.max(0, args.nowMs - args.lastEventAtMs);
  const sinceQuietBase = Math.max(0, args.nowMs - quietFrom);
  const timedOut = sinceSend >= ariThread.hardTimeoutMs;
  const noWord = !timedOut && sinceEvent >= ariThread.noWordMs;
  return {
    quiet: !timedOut && !noWord && sinceEvent >= ariThread.quietMs,
    elapsedSeconds:
      sinceSend >= ariThread.elapsedMs ? Math.floor(sinceSend / 1_000) : null,
    longWait: !timedOut && !noWord && sinceQuietBase >= ariThread.longWaitMs,
    noWord,
    timedOut,
  };
}

// ───────────────────────────── next prompts ────────────────────────────────

export interface AriSuggestedPrompt {
  label: string;
  prompt: string;
  fillOnly: boolean;
}

/**
 * §9.3 — `suggested_prompts` [{label, prompt, fill_only}], max 3. Rendered
 * only when the server sends them; the client never invents a prompt.
 */
export function parseAriSuggestedPrompts(value: unknown): AriSuggestedPrompt[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return [];
      const row = entry as Record<string, unknown>;
      const label = typeof row.label === "string" ? row.label.trim() : "";
      const prompt = typeof row.prompt === "string" ? row.prompt.trim() : label;
      if (!label || !prompt || label.length > 60 || prompt.length > 500)
        return [];
      return [{ label, prompt, fillOnly: row.fill_only === true }];
    })
    .slice(0, 3);
}

export function ariMessageSuggestedPrompts(
  message: AgentMessage,
): AriSuggestedPrompt[] {
  return parseAriSuggestedPrompts(
    (message.content as { structured?: { suggested_prompts?: unknown } })
      .structured?.suggested_prompts,
  );
}

// ───────────────────────────── grouping ────────────────────────────────────

/**
 * The turn an Ari-side row belongs to: its own client turn id, else the
 * owner row it follows (committed history without ids still forms a turn),
 * else the row itself.
 */
export function ariTurnKeyOf(
  message: Pick<AgentMessage, "id" | "client_turn_id">,
  currentOwnerKey: string | null,
): string {
  return message.client_turn_id ?? currentOwnerKey ?? `m:${message.id}`;
}

export function ariOwnerKeyOf(
  message: Pick<AgentMessage, "id" | "client_turn_id">,
): string {
  return message.client_turn_id ?? `u:${message.id}`;
}

/** True for the local streaming draft (never persisted, never rated). */
export function isLocalAriMessage(message: Pick<AgentMessage, "id">): boolean {
  return message.id.startsWith("local-");
}
