// Issue #4637 — the additive activity-detail and durable work-trail contract.

import { emitOwnerText } from "./ariOwnerEmit.ts";
import {
  ARI_ACTIVITY_LABEL_KEYS,
  type AriActivityLabelKey,
} from "./ariPresentation/activityLabels.ts";
import { toolOwnerPhrase } from "./ariPresentation/toolLabels.ts";
import type { AriReplyFix } from "./agentReliabilityHttp.ts";

export type AriActivityStepKey =
  | "context"
  | "understanding"
  | "read"
  | "research"
  | "plan"
  | "answering"
  | "verify"
  | "card"
  | "retry";

export type AriActivityOutcome = "ok" | "empty" | "failed";

export interface AriActivityDetailV1 {
  v: 1;
  step_key: AriActivityStepKey;
  label_key: AriActivityLabelKey;
  label: string;
  subject?: string;
  index?: number;
  total?: number;
  outcome?: AriActivityOutcome;
  /** #4599 B3: a brand-scoped read's brand is the chat's brand (ids only). */
  brand_matches_active?: boolean;
}

export interface AriWorkTrailV1 {
  v: 1;
  steps: Array<{
    label_key: AriActivityLabelKey;
    label: string;
    outcome: AriActivityOutcome;
  }>;
  checked_count: number;
  elapsed_ms: number;
  /** #4599 R4: lines the rewrite fixed before the answer was shown. */
  fixed_count?: number;
  /** #4599 R4: lines left out because they couldn't be double-checked. */
  left_out_count?: number;
  /** #4599 R4: each fix in plain words, for the expanded trail. */
  fixes?: AriReplyFix[];
}

const STEP_KEYS = new Set<AriActivityStepKey>([
  "context",
  "understanding",
  "read",
  "research",
  "plan",
  "answering",
  "verify",
  "card",
  "retry",
]);
const LABEL_KEYS = new Set<string>(ARI_ACTIVITY_LABEL_KEYS);
const OUTCOMES = new Set<AriActivityOutcome>(["ok", "empty", "failed"]);
const TRAIL_STEPS = new Set<AriActivityStepKey>([
  "read",
  "research",
  "verify",
]);
const OWNER_UNSAFE_VALUE =
  /(?:[0-9a-f]{8}-[0-9a-f-]{27,}|\b[^\s@]+@[^\s@]+\.[^\s@]+\b|\+?\d[\d ()-]{7,}\d)/i;
const OWNER_UNSAFE_CODE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

interface TrailEntry {
  detail: AriActivityDetailV1;
  outcome: AriActivityOutcome | null;
}

const trails = new Map<string, TrailEntry[]>();
const MAX_TRACKED_ATTEMPTS = 256;

function boundedInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 &&
      value <= 100
    ? value
    : undefined;
}

function safeOwnerLabel(value: unknown, max: number): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const safe = emitOwnerText("activity_label", value.trim().slice(0, max), {
    surface: "ari_activity_detail",
  });
  if (
    !safe || OWNER_UNSAFE_VALUE.test(safe) || OWNER_UNSAFE_CODE.test(safe)
  ) return null;
  return safe.slice(0, max);
}

/** Invalid detail becomes null so the caller can append the legacy event. */
export function safeAriActivityDetail(
  value: unknown,
): AriActivityDetailV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.v !== 1 || !STEP_KEYS.has(row.step_key as AriActivityStepKey) ||
    !LABEL_KEYS.has(String(row.label_key ?? ""))
  ) return null;
  const label = safeOwnerLabel(row.label, 80);
  if (!label) return null;
  const subject = row.subject === undefined
    ? undefined
    : safeOwnerLabel(row.subject, 60);
  if (row.subject !== undefined && !subject) return null;
  const outcome = row.outcome === undefined
    ? undefined
    : OUTCOMES.has(row.outcome as AriActivityOutcome)
    ? row.outcome as AriActivityOutcome
    : null;
  if (outcome === null) return null;
  const index = row.index === undefined ? undefined : boundedInteger(row.index);
  const total = row.total === undefined ? undefined : boundedInteger(row.total);
  if (row.index !== undefined && index === undefined) return null;
  if (row.total !== undefined && (total === undefined || total === 0)) {
    return null;
  }
  const detail: AriActivityDetailV1 = {
    v: 1,
    step_key: row.step_key as AriActivityStepKey,
    label_key: row.label_key as AriActivityLabelKey,
    label,
    ...(subject ? { subject } : {}),
    ...(index !== undefined ? { index } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(outcome ? { outcome } : {}),
  };
  return new TextEncoder().encode(JSON.stringify(detail)).byteLength <= 2_000
    ? detail
    : null;
}

export function ariApprovedActionDetail(
  toolName: string,
): AriActivityDetailV1 | null {
  const phrase = toolOwnerPhrase(toolName) ?? "this action";
  return safeAriActivityDetail({
    v: 1,
    step_key: "card",
    label_key: "preparing_card",
    label: `Working on ${phrase}`,
  });
}

export function rememberAriActivityStep(
  attemptId: string,
  value: unknown,
): AriActivityDetailV1 | null {
  const detail = safeAriActivityDetail(value);
  if (!detail) return null;
  if (TRAIL_STEPS.has(detail.step_key)) {
    if (!trails.has(attemptId) && trails.size >= MAX_TRACKED_ATTEMPTS) {
      const oldestAttemptId = trails.keys().next().value;
      if (typeof oldestAttemptId === "string") trails.delete(oldestAttemptId);
    }
    const entries = trails.get(attemptId) ?? [];
    entries.push({ detail, outcome: detail.outcome ?? null });
    trails.set(attemptId, entries.slice(-8));
  }
  return detail;
}

/** Complete the newest matching real step without emitting a second row. */
export function finishAriActivityStep(
  attemptId: string,
  labelKey: AriActivityLabelKey,
  outcome: AriActivityOutcome,
  stepIndex?: number,
): void {
  const entries = trails.get(attemptId);
  if (!entries) return;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.detail.label_key !== labelKey) continue;
    if (entry.outcome !== null) continue;
    if (stepIndex !== undefined && entry.detail.index !== stepIndex) continue;
    entry.outcome = outcome;
    return;
  }
}

export function ariWorkTrailForAttempt(
  attemptId: string,
  elapsedMs: number,
  fixes: readonly AriReplyFix[] = [],
): AriWorkTrailV1 | null {
  const entries = trails.get(attemptId) ?? [];
  if (entries.length === 0 && fixes.length === 0) return null;
  const steps = entries.slice(-8).map((entry) => ({
    label_key: entry.detail.label_key,
    label: entry.detail.label,
    // #4599 R4: the fixing step ends when the answer is emitted.
    outcome: entry.outcome ??
      (entry.detail.label_key === "fixing_answer" ? "ok" : "failed"),
  }));
  const fixed = fixes.filter((fix) => fix.kind === "fixed").length;
  const leftOut = fixes
    .filter((fix) => fix.kind === "left_out")
    .reduce((sum, fix) => sum + (Number(/\d+/.exec(fix.label)?.[0]) || 1), 0);
  return {
    v: 1,
    steps,
    // The fixing step is shown as "fixed N", never as a thing checked.
    checked_count: steps.filter((step) => step.label_key !== "fixing_answer")
      .length,
    elapsed_ms: Math.max(0, Math.floor(elapsedMs)),
    ...(fixed > 0 ? { fixed_count: fixed } : {}),
    ...(leftOut > 0 ? { left_out_count: leftOut } : {}),
    ...(fixes.length > 0 ? { fixes: fixes.map((fix) => ({ ...fix })) } : {}),
  };
}

export function clearAriActivityTrail(attemptId: string): void {
  trails.delete(attemptId);
}
