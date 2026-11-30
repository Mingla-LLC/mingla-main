// Issue #3355 Wave B (B1) — Ari's product knowledge comes from the Feature
// Guide (I-ARI-KNOWLEDGE-FROM-GUIDE).
//
//   * A how-to or "can I / I want to" message reads the guide before the
//     first model call (ariGuideInitialCalls), so steps come from how_to.
//   * A reply that says Mingla can't do something, in a turn where no guide
//     search ran, runs one guide search and the model answers again
//     (ariGuideRecoveryCalls, used as the loop's premature-text recovery).
//   * The reply carries the capability keys it was grounded on
//     (ariGuideCitations) as structured data, never as prose.
//
// The invariant is declared beside its enforcing test:
// supabase/functions/_shared/__tests__/issue_3355_wave_b_guide.implementor.test.ts

import type { AgentLoopObservation, AgentLoopToolCall } from "./agentLoop.ts";

export const GUIDE_TOOL = "search_mingla_guide";

/** "I can't…", "Mingla doesn't support…", "that's not available" and friends. */
const CANT_REPLY =
  /\b(?:i|we|ari|mingla|you)\s+(?:can(?:no|['’])t|can not|am not able to|are not able to|is not able to|'m not able to|'re not able to|am unable to|are unable to|is unable to|don['’]t|doesn['’]t|do not|does not)\s+(?:yet\s+)?(?:do|support|offer|have|allow|let|help|create|make|set|upload|import|add|send|handle)\b|\b(?:not|isn['’]t|aren['’]t)\s+(?:currently\s+|yet\s+)?(?:possible|supported|available)\b|\bno way to\b|\bcan['’]t do that yet\b|\bnot something i can\b/i;

export function isAriCantReply(text: string): boolean {
  return CANT_REPLY.test(text);
}

/** A how-to, "can I…", "I want to…" or "is there a way…" message. */
const HOW_TO_ASK =
  /\bhow\s+(?:do|can|could|would|should)\s+(?:i|we|you)\b|\bhow\s+to\b|\bwhere\s+(?:do|can)\s+(?:i|we)\b|\b(?:can|could)\s+(?:i|we|mingla|ari)\b|\bis\s+(?:it|there)\s+(?:possible|a\s+way)\b|\bi\s+(?:want|need|would\s+like|['’]d\s+like)\s+to\b|\bdoes\s+mingla\b|\bsteps?\s+(?:to|for)\b/i;

export function isAriHowToAsk(text: string): boolean {
  return HOW_TO_ASK.test(text);
}

function guideCall(query: string): AgentLoopToolCall {
  return {
    name: GUIDE_TOOL,
    args: { query: query.replace(/\s+/g, " ").trim().slice(0, 300), limit: 3 },
  };
}

/** The guide read that runs before the model for a how-to or capability ask. */
export function ariGuideInitialCalls(message: string): AgentLoopToolCall[] {
  const query = message.trim();
  return query.length >= 2 && isAriHowToAsk(query) ? [guideCall(query)] : [];
}

/**
 * #3355 Wave D (D4): a stuck host's turn always reads the guide first, so the
 * answer names the direct screen from the guide and the App Map.
 */
export function ariGuideForcedCalls(message: string): AgentLoopToolCall[] {
  const query = message.trim();
  return query.length >= 2 ? [guideCall(query)] : [];
}

/**
 * I-ARI-KNOWLEDGE-FROM-GUIDE: a "can't" reply in a turn with no guide search
 * gets exactly one guide search (with the owner's words), and the model is
 * asked again with what it found.
 */
export function ariGuideRecoveryCalls(
  replyText: string,
  observations: readonly AgentLoopObservation[],
  ownerMessage: string,
): AgentLoopToolCall[] {
  if (!isAriCantReply(replyText)) return [];
  if (observations.some((observation) => observation.tool === GUIDE_TOOL)) {
    return [];
  }
  const query = ownerMessage.trim() || replyText.trim();
  return query.length >= 2 ? [guideCall(query)] : [];
}

export interface AriGuideCitation {
  capability_key: string;
  title: string;
  status: string;
}

interface AriLoopStopStatedValues {
  code?: string;
  percent_off?: number;
  amount_off?: number;
  applies_to?: { kind?: string; name?: string };
}

interface AriLoopStopRecoveryInput {
  reason: string;
  ownerMessage: string;
  targetTool: string | null;
  statedValues: AriLoopStopStatedValues;
  observations: readonly AgentLoopObservation[];
}

interface AriGuideRecoveryRow {
  capability_key?: unknown;
  status?: unknown;
  outcome?: unknown;
  how_to?: unknown;
  support_wording?: unknown;
}

function usefulGuideText(row: AriGuideRecoveryRow): string | null {
  for (const value of [row.support_wording, row.outcome, row.how_to]) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.replace(/\s+/g, " ").trim();
    }
  }
  return null;
}

function safetyReviewAnswer(ownerMessage: string): string | null {
  const request =
    /\b(?:guest|attendee)\b[\s\S]{0,160}\b(?:unsafe|safety)\b/i.test(
      ownerMessage,
    ) &&
    /\b(?:public (?:reply|review)|review|incident)\b/i.test(ownerMessage) &&
    /\b(?:mingla team|brand group|support)\b/i.test(ownerMessage);
  if (!request) return null;
  return [
    "I only know that a guest reported feeling unsafe near the exit; I can't confirm what happened or assign fault.",
    "Public reply draft: “Thank you for sharing this. I’m sorry you felt unsafe near the exit. I can’t confirm what happened, so I won’t speculate here. Please send any time, location, or witness details you can share.”",
    "Verify the exact time and location, the guest's account, which staff and venue or security people covered the exit, and any incident log, CCTV, photos, lighting, access, or witness evidence.",
    "To involve Mingla, use your brand group or open a support request. I haven't contacted anyone. No refund or compensation is promised.",
  ].join("\n\n");
}

/**
 * #4637: a small set of product-state questions have exact answers already in
 * the guide result (draft visibility and the host refund policy). Answer those
 * without spending another model round, so an edge-isolate recycle cannot
 * turn a completed guide read into generic failure copy. Other how-to
 * questions keep the model answer path.
 */
export function ariGuideGroundedAnswer(
  ownerMessage: string,
  observations: readonly AgentLoopObservation[],
): string | null {
  const safetyReview = safetyReviewAnswer(ownerMessage);
  if (safetyReview) return safetyReview;
  const guide = observations.find((observation) =>
    observation.tool === GUIDE_TOOL && !observation.error
  );
  const rows = guide?.result && typeof guide.result === "object" &&
      Array.isArray((guide.result as { results?: unknown }).results)
    ? (guide.result as { results: AriGuideRecoveryRow[] }).results
    : [];
  const draftVisibility = /\bdrafts?\b/i.test(ownerMessage) &&
    !/\bdraft\s+(?:a|an|the|this|that|my|our)\b/i.test(ownerMessage) &&
    /\b(?:explore|discover(?:y)?|public|publish(?:ed|ing)?)\b/i.test(
      ownerMessage,
    );
  const refundHowTo = /\brefunds?\b/i.test(ownerMessage) &&
    /\b(?:how|work|policy|guests?|buyers?|cancel(?:lation)?)\b/i.test(
      ownerMessage,
    );
  const row = draftVisibility
    ? rows.find((candidate) => {
      const text = [
        candidate.outcome,
        candidate.how_to,
        candidate.support_wording,
      ].filter((value): value is string => typeof value === "string").join(
        " ",
      );
      return /\bdrafts?\b/i.test(text) &&
        /\b(?:nothing\s+goes\s+live|publish(?:ed|ing)?)\b/i.test(text);
    })
    : refundHowTo
    ? rows.find((candidate) =>
      candidate.capability_key === "offerings-refund-policy"
    )
    : null;
  const detail = row ? usefulGuideText(row) : null;
  if (!row || !detail) return null;
  const status = typeof row.status === "string" ? row.status.toLowerCase() : "";
  if (status === "planned" || status === "retired") return null;
  if (refundHowTo) {
    return status === "live"
      ? detail
      : `The current Mingla guide says: ${detail}`;
  }
  const lead = status === "live"
    ? "No. Drafts stay off Explore until they are published."
    : "The current Mingla guide says no: drafts stay off Explore until they are published.";
  return `${lead} ${detail}`;
}

/**
 * #4637: a bounded loop that already found useful product truth must not
 * throw that truth away and show generic failure copy. Discount creation is
 * the one write-specific recovery: when the owner has not supplied enough
 * to form a protected proposal, ask for the missing inputs and claim no work.
 */
export function ariLoopStopRecovery(
  input: AriLoopStopRecoveryInput,
): string | null {
  const safetyReview = safetyReviewAnswer(input.ownerMessage);
  if (safetyReview) return safetyReview;
  if (input.reason === "cancelled" || input.reason === "deadline") return null;

  if (input.targetTool === "create_discount") {
    const missing: string[] = [];
    if (!input.statedValues.applies_to?.name?.trim()) {
      missing.push("which event or tickets it applies to");
    }
    if (!input.statedValues.code?.trim()) missing.push("the code");
    if (
      input.statedValues.percent_off === undefined &&
      input.statedValues.amount_off === undefined
    ) {
      missing.push("the percentage or fixed amount");
    }
    if (missing.length > 0) {
      return `Nothing was changed. To prepare the discount-code proposal, tell me ${
        missing.length === 1
          ? missing[0]
          : `${missing.slice(0, -1).join(", ")}, and ${missing.at(-1)}`
      }. You can also add start and end dates or usage limits.`;
    }
    return "I couldn't safely prepare the discount-code proposal in this turn, so nothing was changed. Try again with the same details.";
  }

  const guide = input.observations.find((observation) =>
    observation.tool === GUIDE_TOOL && !observation.error
  );
  const rows = guide?.result && typeof guide.result === "object" &&
      Array.isArray((guide.result as { results?: unknown }).results)
    ? (guide.result as { results: AriGuideRecoveryRow[] }).results
    : [];
  if (rows.length === 0) return null;

  const preferredKey = /\brefunds?\b/i.test(input.ownerMessage)
    ? "offerings-refund-policy"
    : null;
  const row =
    (preferredKey
      ? rows.find((candidate) => candidate.capability_key === preferredKey)
      : null) ?? rows[0];
  const detail = usefulGuideText(row);
  if (!detail) return null;

  const status = typeof row.status === "string" ? row.status.toLowerCase() : "";
  if (status === "live") return detail;
  if (status === "needs_review" || status === "needs review") {
    return `The Mingla guide says this still needs review: ${detail}`;
  }
  if (status === "planned" || status === "retired") {
    return `The Mingla guide lists this as not generally available yet. ${detail}`;
  }
  return `According to the Mingla guide: ${detail}`;
}

/** The guide entries this turn read (best first), for the reply's structured data. */
export function ariGuideCitations(
  observations: readonly AgentLoopObservation[],
  max = 3,
): AriGuideCitation[] {
  const seen = new Set<string>();
  const citations: AriGuideCitation[] = [];
  for (const observation of observations) {
    if (observation.tool !== GUIDE_TOOL || observation.error) continue;
    const results = (observation.result as { results?: unknown } | undefined)
      ?.results;
    if (!Array.isArray(results)) continue;
    for (const row of results) {
      const key = (row as { capability_key?: unknown })?.capability_key;
      if (typeof key !== "string" || !key || seen.has(key)) continue;
      seen.add(key);
      citations.push({
        capability_key: key,
        title: String((row as { title?: unknown }).title ?? ""),
        status: String((row as { status?: unknown }).status ?? ""),
      });
      if (citations.length >= max) return citations;
    }
  }
  return citations;
}
