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
  AriWorkTrailFixV1,
  AriWorkTrailV1,
} from "../../services/agentChatService";
import type {
  AriActivityEvent,
  AriActivityEventType,
} from "../../services/ariTurnService";
import { ariThread } from "../../constants/designSystem";
import {
  activityLabelForEvent,
  ARI_FIXING_LABEL_KEY,
} from "./ariActivityLabel";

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
  /** #4599 — the stopped user row's meta line and its resend button. */
  stillHere: "Your message is still here",
  sendAgain: "Send again",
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
  const trail: AriWorkTrailV1 = {
    v: 1,
    // #4599: a fix step is shown through the fix count, never as a step row.
    steps: steps.filter((step) => step.label_key !== ARI_FIXING_LABEL_KEY),
    checked_count: row.checked_count,
    elapsed_ms: Math.floor(row.elapsed_ms),
  };
  // #4599 one checked answer — optional, additive; an invalid value is
  // dropped on its own and never voids the trail.
  const fixedCount = countOrNull(row.fixed_count);
  const leftOutCount = countOrNull(row.left_out_count);
  if (fixedCount !== null) trail.fixed_count = fixedCount;
  if (leftOutCount !== null) trail.left_out_count = leftOutCount;
  const fixes = parseTrailFixes(row.fixes);
  if (fixes.length > 0) trail.fixes = fixes;
  return trail;
}

function countOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

const FIX_KINDS = new Set(["fixed", "left_out"]);

function parseTrailFixes(value: unknown): AriWorkTrailFixV1[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return [];
      const fix = entry as Record<string, unknown>;
      const label = typeof fix.label === "string" ? fix.label.trim() : "";
      if (!label || label.length > 120 || !FIX_KINDS.has(String(fix.kind)))
        return [];
      return [{ label, kind: fix.kind as AriWorkTrailFixV1["kind"] }];
    })
    .slice(0, 8);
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
const UNCOUNTED_LABEL_KEYS = new Set([
  "reading_message",
  "writing_answer",
  // #4599: the fix step is counted as "fixed N", not as a checked thing.
  ARI_FIXING_LABEL_KEY,
]);

/** #4599 — the live step is Ari rewriting after a failed check (orb `revise`). */
export function ariStepIsFixing(event: AriActivityEvent | null): boolean {
  return (
    event?.detail?.v === 1 && event.detail.label_key === ARI_FIXING_LABEL_KEY
  );
}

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

/** #4599 — what the done line says about fixes (both may be set). */
export interface AriTrailFixCounts {
  fixed: number;
  leftOut: number;
}

const NO_FIXES: AriTrailFixCounts = { fixed: 0, leftOut: 0 };

/** One piece of the done line; `fix` pieces render in the theme's `fixText`. */
export interface AriTrailSegment {
  text: string;
  fix: boolean;
}

/**
 * §5.2 done — "Checked N things · Ns", or "Answered in Ns" with 0 steps.
 * #4599: "Checked N things · fixed F · Ns" and/or "· L left out ·"; with 0
 * steps and fixes, "Answered in Ns · fixed F" and/or "· L left out".
 */
export function ariTrailSegments(
  count: number,
  seconds: number,
  fixes: AriTrailFixCounts = NO_FIXES,
): AriTrailSegment[] {
  const fixParts: AriTrailSegment[] = [];
  if (fixes.fixed > 0)
    fixParts.push({ text: `fixed ${fixes.fixed}`, fix: true });
  if (fixes.leftOut > 0)
    fixParts.push({ text: `${fixes.leftOut} left out`, fix: true });
  if (count <= 0 && fixParts.length === 0)
    return [{ text: `Answered in ${seconds}s`, fix: false }];
  // #4599 one card: a brand without the activity rollout sends a 0-step trail
  // that still carries fixes; it reads "Answered in Ns · fixed F".
  if (count <= 0)
    return [{ text: `Answered in ${seconds}s`, fix: false }, ...fixParts].flatMap(
      (part, index) =>
        index === 0 ? [part] : [{ text: " · ", fix: false }, part],
    );
  const parts: AriTrailSegment[] = [];
  if (count > 0)
    parts.push({
      text: `Checked ${count} ${count === 1 ? "thing" : "things"}`,
      fix: false,
    });
  parts.push(...fixParts, { text: `${seconds}s`, fix: false });
  return parts.flatMap((part, index) =>
    index === 0 ? [part] : [{ text: " · ", fix: false }, part],
  );
}

export function ariTrailLine(
  count: number,
  seconds: number,
  fixes: AriTrailFixCounts = NO_FIXES,
): string {
  return ariTrailSegments(count, seconds, fixes)
    .map((segment) => segment.text)
    .join("");
}

/** #4599 — the fix counts a committed trail carries (0 when absent). */
export function ariTrailFixCounts(
  trail: AriWorkTrailV1 | null,
): AriTrailFixCounts {
  if (!trail) return NO_FIXES;
  const fixes = trail.fixes ?? [];
  return {
    fixed:
      trail.fixed_count ?? fixes.filter((fix) => fix.kind === "fixed").length,
    leftOut:
      trail.left_out_count ??
      fixes.filter((fix) => fix.kind === "left_out").length,
  };
}

/** §7 — the trail button's spoken label. */
export function ariTrailAccessibilityLabel(
  count: number,
  seconds: number,
  expanded: boolean,
  fixes: AriTrailFixCounts = NO_FIXES,
): string {
  const unit = seconds === 1 ? "second" : "seconds";
  const fixed =
    fixes.fixed > 0
      ? `, fixed ${fixes.fixed} ${fixes.fixed === 1 ? "detail" : "details"}`
      : "";
  const leftOut =
    fixes.leftOut > 0
      ? `, left out ${fixes.leftOut} ${fixes.leftOut === 1 ? "line" : "lines"}`
      : "";
  if (count <= 0 && !fixed && !leftOut) return `Answered in ${seconds} ${unit}`;
  if (count <= 0)
    return `Answered in ${seconds} ${unit}${fixed}${leftOut}. ${expanded ? "Hide steps" : "Show steps"}`;
  const checked =
    count > 0
      ? `Checked ${count} ${count === 1 ? "thing" : "things"}`
      : "Answered";
  return `${checked}${fixed}${leftOut} in ${seconds} ${unit}. ${expanded ? "Hide steps" : "Show steps"}`;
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

// ───────────────────────────── scope line ──────────────────────────────────

/**
 * #4599 — `structured.scope`: the answer covered only some of the host's
 * brands. Comes from the server's read record, never from Ari's wording.
 */
export interface AriAnswerScope {
  checked: string[];
  total: number;
  message: string;
}

export function parseAriScope(value: unknown): AriAnswerScope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.checked)) return null;
  const checked = row.checked.flatMap((name: unknown) =>
    typeof name === "string" && name.trim() && name.trim().length <= 80
      ? [name.trim()]
      : [],
  );
  const total = row.total;
  const message = typeof row.message === "string" ? row.message.trim() : "";
  if (
    checked.length === 0 ||
    checked.length !== row.checked.length ||
    typeof total !== "number" ||
    !Number.isInteger(total) ||
    total <= checked.length ||
    total > 10_000 ||
    !message ||
    message.length > 500
  )
    return null;
  return { checked, total, message };
}

/** "Checked A only", "Checked A and B only", "Checked K of your N brands". */
export function ariScopeText(scope: AriAnswerScope): string {
  const [first, second] = scope.checked;
  if (scope.checked.length === 1) return `Checked ${first} only`;
  if (scope.checked.length === 2) return `Checked ${first} and ${second} only`;
  return `Checked ${scope.checked.length} of your ${scope.total} brands`;
}

export function ariScopeButtonLabel(scope: AriAnswerScope): string {
  return `Check all ${scope.total}`;
}

export function ariMessageScope(message: AgentMessage): AriAnswerScope | null {
  return parseAriScope(
    (message.content as { structured?: { scope?: unknown } }).structured?.scope,
  );
}

// ───────────────────────────── user row meta ───────────────────────────────

/**
 * #4599 — the meta line under the host's own message. A turn stopped before
 * any answer text says the message is still here (with Send again) instead of
 * "Sent"; a stopped turn that has text keeps "Sent" (its body says stopped).
 */
export function ariUserRowMeta(
  localDelivery: string | undefined,
  turnHasAnswerText: boolean,
): "sending" | "sent" | "stopped" | null {
  if (!localDelivery || localDelivery === "failed") return null;
  if (localDelivery === "sending") return "sending";
  if (localDelivery === "stopped" && !turnHasAnswerText) return "stopped";
  return "sent";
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
