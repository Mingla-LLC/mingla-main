// Issue #3355 — deterministic quality detection and the independent sanitised
// improvement archive. No raw transcript is copied into these tables.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { sanitizeAriText, sanitizeAriValue } from "./agentSanitization.ts";
import { ariRawCodeKinds, asksWhichBrand } from "./ariOwnerCopy.ts";

export type AriQualitySignal =
  | "generic_error"
  | "tool_failure"
  | "repeated_request"
  | "unsupported_capability"
  | "unverified_claim"
  | "missing_citation"
  | "excessive_latency"
  | "loop_budget_exhausted"
  | "negative_feedback"
  | "intent_mismatch"
  | "presentation_defect"
  | "turn_failed"
  | "stream_correction"
  | "action_continuation_failed"
  | "routing_capped"
  | "answer_shape_repaired"
  // #4599 W1 (spec §8): the reply contract's breaks.
  | "raw_code_in_reply"
  | "raw_code_in_card"
  | "form_reply"
  | "brand_question_in_scope"
  | "claim_check_unverified"
  | "brand_scope_repaired"
  | "prose_codes_stripped"
  // #4599 follow-up (spec §4.3): Ari corrected itself inside a reply, and
  // the fact check corrected or removed a count.
  | "self_correction"
  | "figure_corrected"
  // #4599 R0: every edit to a reply, and the rewrite step's outcome.
  | "claim_replaced"
  | "claim_removed"
  | "truth_removed"
  | "reply_revised"
  | "revise_skipped_budget"
  | "revise_failed";

export interface AriQualityInput {
  userId: string;
  conversationId: string;
  userMessageId?: string | null;
  assistantMessageId?: string | null;
  userText: string;
  assistantText: string;
  toolTrace?: unknown[];
  promptVersion?: string | null;
  modelVersion?: string | null;
  capabilityIds?: string[];
  errorCodes?: string[];
  latencyMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedInputTokens?: number | null;
  thinkingTokens?: number | null;
  modelCalls?: number | null;
  estimatedCostMicros?: number | null;
  routeTier?: "quick" | "considered" | "deep" | null;
  streamMode?: "streamed" | "buffered" | "none" | null;
  runtimeKeys?: string[];
  phaseMs?: Record<string, number> | null;
  firstProgressMs?: number | null;
  firstTextMs?: number | null;
  completeMs?: number | null;
  pricingVersion?: string | null;
  attemptStatus?: string | null;
  answerReadyMs?: number | null;
  firstWordShownMs?: number | null;
  paceTier?: string | null;
  heldMs?: number | null;
  loopBudgetExhausted?: boolean;
  researchExpected?: boolean;
  hasSources?: boolean;
  previousUserTexts?: string[];
  runtimeSignals?: readonly AriQualitySignal[];
  /**
   * #4599 W1: the visible labels and values of the turn's stored card
   * (ariRenditionVisibleText), graded like the reply.
   */
  renditionText?: readonly string[];
  /** #4599 W1: the conversation has a brand_id (an active brand). */
  activeBrandSet?: boolean;
  /** #4599 W1: the turn is a guided setup step, which may list fields. */
  guidedSetup?: boolean;
}

/**
 * #4599 W1 (spec §8, group F): markdown anywhere in a line — bold, underline
 * bold, inline code, a heading or a code fence — not only at a line start.
 * A hashtag ("#AfrobeatsLive") or "#1" is not a heading.
 */
const MARKDOWN_PATTERNS: readonly RegExp[] = [
  /(^|\n)\s*(?:#{1,6}\s|```|\*\*)/,
  /\*\*[^*\n]+\*\*/,
  /(^|[^\w])__[^_\n]+__(?!\w)/,
  /`[^`\n]+`/,
  /```/,
  /(?:^|\s)#{2,6}\s+\S/,
];

export function hasAriMarkdown(text: string): boolean {
  return MARKDOWN_PATTERNS.some((pattern) => pattern.test(text));
}

const LIST_LINE = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(.+)$/;

/** Offers Ari makes ("Want me to draft a post?") are not form fields. */
const OFFER_LEAD =
  /^(?:\*\*)?(?:want me to|should i|shall i|would you like me to|do you want me to|i can|can i|happy to|let me|or i can)\b/i;
/** Field names a create form asks for (tester P3-2: "- Event name"). */
const FIELD_NAME =
  /^(?:(?:the\s+)?(?:event|trip|experience|venue|brand|ticket)\s+)?(?:name|title|date|dates|start(?:\s+(?:date|time))?|end(?:\s+(?:date|time))?|time|times|time ?zone|venue|location|address|city|price|prices|capacity|description|visibility|category|hours|duration|currency|tickets?(?:\s+types?)?)$/i;

/** A list item that asks for a field rather than stating something. */
function asksForField(item: string): boolean {
  const trimmed = item.trim();
  if (OFFER_LEAD.test(trimmed)) return false;
  const plain = trimmed.replace(/[*_`]/g, "").trim();
  return trimmed.includes("?") || /\be\.g\./i.test(trimmed) ||
    /^\*\*[^*]+\*\*\s*:?\s*$/.test(trimmed) ||
    /^\*\*[^*]+:\*\*\s*$/.test(trimmed) ||
    // "1. Event name:" — a label waiting for its value.
    /^[^:]{1,40}:\s*$/.test(plain) ||
    // "- Event name" — a bare field name.
    FIELD_NAME.test(plain.replace(/[:.]$/, "").trim());
}

/**
 * #4599 W1 (spec §8, group B): three or more list lines that each ask for a
 * field — a form in prose instead of a draft or the guided setup. Offers
 * ("Want me to…?", "Should I…?") are not fields.
 */
export function isAriFormReply(text: string): boolean {
  let fields = 0;
  for (const line of String(text ?? "").split("\n")) {
    const item = line.match(LIST_LINE)?.[1];
    if (item && asksForField(item)) fields += 1;
  }
  return fields >= 3;
}

/** Rendition keys a host reads; ids, routes, kinds and versions are not. */
const VISIBLE_RENDITION_KEYS = new Set([
  "eyebrow",
  "title",
  "body",
  "label",
  "value",
  "detail",
  "text",
  "subtitle",
  "caption",
  "description",
  "prompt",
  "transition_label",
  "delta",
]);

/**
 * #4599 W1: the words a host can read on a stored card: titles, bodies,
 * labels and values of every block, list items and table cells. Ids,
 * routes, actions' payloads and schema fields are never included.
 */
export function ariRenditionVisibleText(rendition: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown, key: string | null, inCells: boolean): void => {
    if (typeof node === "string") {
      if (
        inCells || key === null || VISIBLE_RENDITION_KEYS.has(key) ||
        key === "items"
      ) {
        if (node.trim()) out.push(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key, inCells);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [childKey, value] of Object.entries(node)) {
      if (childKey === "payload" || childKey === "route") continue;
      walk(value, childKey, inCells || childKey === "cells");
    }
  };
  if (rendition && typeof rendition === "object") {
    for (const [key, value] of Object.entries(rendition)) {
      if (key === "rendition_id" || key === "kind") continue;
      walk(value, key, false);
    }
  }
  return out;
}

/**
 * #4599 W1 (spec §6/§8): a claim check that fell back — it timed out, hit the
 * turn deadline, errored or returned nothing usable — did not verify the
 * reply. Brand-agnostic: it applies to every brand's turn, pilot or not.
 */
export function ariClaimCheckUnverified(check: {
  source: string;
  reason: string;
}): boolean {
  return check.source === "fallback" &&
    ["timeout", "deadline", "error", "invalid"].includes(check.reason);
}

/** One sanitised trace entry, the same shape as an agent-loop observation. */
export interface AriTraceRead {
  tool: string;
  error?: { code?: string | null } | null;
  elapsedMs?: number;
}

/**
 * #4599 W1 (spec §9, R1): the training trace is the agent loop's
 * observations plus the reads a direct-read or loop_off turn ran itself.
 */
export function ariQualityTrace(
  loopObservations: unknown,
  reads: readonly AriTraceRead[] = [],
): unknown[] {
  return [
    ...(Array.isArray(loopObservations) ? loopObservations : []),
    ...reads.map((read) => ({
      tool: read.tool,
      outcome: read.error ? "failed" : "completed",
      error_code: read.error?.code ?? null,
      elapsed_ms: read.elapsedMs ?? 0,
    })),
  ];
}

// I-ARI-SELF-CORRECTION-GRADED is declared in issue_4599_self_correction.implementor.test.ts.

/**
 * (c): "my count of 48 above was off". #4599 rework (tester X5): "the
 * number is off by default" or "the total is wrong in the old export" is
 * not Ari retracting itself, so a "the …" form needs a pointer back to an
 * earlier figure ("above", "earlier", "I gave") or the figure itself.
 */
const FIGURE_RETRACTION =
  /\b(my|the)\s+(?:count|total|number|figure|tally|math|maths|calculation)\b[^.\n]{0,30}\b(?:was|is)\s+(?:off|wrong|incorrect|a mistake|mistaken)\b/i;
const POINTS_BACK =
  /\b(?:above|earlier|before|previous(?:ly)?|I\s+(?:gave|said|mentioned|quoted|listed|wrote))\b|\b(?!(?:19|20)\d{2}\b)\d/i;

function retractsFigure(plain: string): boolean {
  const match = FIGURE_RETRACTION.exec(plain);
  if (!match) return false;
  return match[1].toLowerCase() === "my" || POINTS_BACK.test(plain);
}

/** (d)-(e): a sentence that retracts an earlier statement. */
const RETRACTION_PATTERNS: readonly RegExp[] = [
  /\bI\s+(?:miscounted|made a mistake|got that wrong|was wrong|misspoke|mis-spoke)\b/i,
  /(?:(?<!\bno\s)\bcorrection\s*(?::|[—–]|-\s)|\blet me correct (?:that|myself)\b|\bscratch that\b|\bstrike that\b)/i,
  // #4599 live check: "I should correct myself: …" (retest, tester P2:
  // "I should correct this before publishing" is not a self-correction).
  /\bI\s+(?:should|need to|must|have to)\s+correct\s+(?:myself|my\s+(?:count|total|number|figure))\b/i,
  // #4599 live check: "That's 20 in the list, not 18." A figure with a list
  // or total word, then the bare figure it replaces. A bare "It's 120, not
  // 100." or "Actually, it's 9, not 8." may answer the host's own number, so
  // it never counts without that word; "That's 5 orders, not 5 tickets", "not 18 as you said"
  // and "2 more than last week, not 3" are not this.
  /(?:^|[.!?:]\s+|\n\s*)(?:(?:actually|sorry|oops|wait)[,—–-]?\s+)?(?:that['’]s|that is|it['’]s|it is)\s+\d[\d,]*\s+(?:(?:in|on)\s+the\s+list|in\s+total|brands?|entries|items),\s*not\s+\d[\d,]*\s*(?:[.!]|$)/im,
];
/** (a) an ellipsis then a reversal; (b) a figure, a reversal, a figure. */
const SELF_CORRECTION_INLINE: readonly RegExp[] = [
  /(?:\.{2,}|…)\s*(?:no|wait|sorry|actually|i mean|correction)\b/i,
  /\d[^.\n]{0,20}?[,;]?\s+(?:no|sorry|i mean|or rather|wait)[,:]\s+\d/i,
];

function withoutAriMarkdown(text: string): string {
  return String(text ?? "").replace(/\*\*|__|`/g, "");
}

/** #4599 (spec §4.3): the reply corrects itself mid-answer. */
export function detectsSelfCorrection(text: string): boolean {
  const plain = withoutAriMarkdown(text);
  return retractsFigure(plain) ||
    [...SELF_CORRECTION_INLINE, ...RETRACTION_PATTERNS].some((pattern) =>
      pattern.test(plain)
    );
}

/**
 * #4599 (spec §4.1.6): one sentence that only retracts an earlier figure,
 * forms (c)-(e) of the self-correction detector.
 */
export function isAriRetractionSentence(sentence: string): boolean {
  const plain = withoutAriMarkdown(sentence);
  return retractsFigure(plain) ||
    RETRACTION_PATTERNS.some((pattern) => pattern.test(plain));
}

function normalized(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")
    .trim();
}

export function detectAriQualitySignals(
  input: AriQualityInput,
): AriQualitySignal[] {
  const signals = new Set<AriQualitySignal>();
  for (const signal of input.runtimeSignals ?? []) signals.add(signal);
  const answer = normalized(input.assistantText);
  const request = normalized(input.userText);
  if (
    /\b(something went wrong|having trouble|try again|unexpected error|could not complete)\b/
      .test(answer)
  ) signals.add("generic_error");
  if ((input.errorCodes?.length ?? 0) > 0) signals.add("tool_failure");
  if (
    /\b(i can(?:not|'t)|not available|not supported|unable to)\b/.test(answer)
  ) signals.add("unsupported_capability");
  if (
    /\b(done|published|sent|created successfully|completed)\b/.test(answer) &&
    (input.toolTrace?.length ?? 0) === 0
  ) signals.add("unverified_claim");
  if (input.researchExpected && !input.hasSources) {
    signals.add("missing_citation");
  }
  if ((input.latencyMs ?? 0) > 25_000) signals.add("excessive_latency");
  if (input.loopBudgetExhausted) signals.add("loop_budget_exhausted");
  if (input.attemptStatus === "failed") signals.add("turn_failed");
  if (
    /\b(no|wrong|that is not|you misunderstood|again|still not|bad answer)\b/
      .test(request)
  ) signals.add("negative_feedback");
  // A narrow, high-confidence detector for a damaging routing failure found
  // during #3355's Harmattan pass: ordinary business-planning language was
  // mistaken for an entertainment "show" and Ari asked for an event date.
  // Keep this asymmetric so a real event-planning request is never flagged.
  const asksForBusinessPlan =
    /\b(plan|strategy|improv(?:e|ing|ement)|grow|growth|marketing|sales|operations)\b/
      .test(request);
  const asksForListing =
    /\b(event|trip|experience|rsvp|concert|party|dinner|listing)\b/.test(
      request,
    ) || /\b(?:live|stage|comedy|fashion) show\b/.test(request);
  const answersWithEventIntake =
    /\b(event direction|future date and time|what date and time|start date and time)\b/
      .test(answer);
  if (asksForBusinessPlan && !asksForListing && answersWithEventIntake) {
    signals.add("intent_mismatch");
  }
  if (hasAriMarkdown(input.assistantText)) {
    signals.add("presentation_defect");
  }
  // #4599 W1 (spec §8): raw values, forms and brand questions. The text
  // detectors are shared with the owner copy gate (ariOwnerCopy.ts).
  if (ariRawCodeKinds(input.assistantText).length > 0) {
    signals.add("raw_code_in_reply");
  }
  if (
    (input.renditionText ?? []).some((text) => ariRawCodeKinds(text).length > 0)
  ) signals.add("raw_code_in_card");
  if (!input.guidedSetup && isAriFormReply(input.assistantText)) {
    signals.add("form_reply");
  }
  if (input.activeBrandSet && asksWhichBrand(input.assistantText)) {
    signals.add("brand_question_in_scope");
  }
  if (detectsSelfCorrection(input.assistantText)) {
    signals.add("self_correction");
  }
  if (
    request.length > 12 &&
    (input.previousUserTexts ?? []).some((value) =>
      normalized(value) === request
    )
  ) signals.add("repeated_request");
  return [...signals];
}

const SIGNAL_TITLE: Record<AriQualitySignal, string> = {
  generic_error: "Ari ended with a generic error",
  tool_failure: "Ari encountered a tool failure",
  repeated_request: "The user had to repeat the request",
  unsupported_capability: "Ari reported a capability gap",
  unverified_claim: "Ari claimed success without a readback",
  missing_citation: "Research answer had no usable sources",
  excessive_latency: "Ari took too long to complete the turn",
  loop_budget_exhausted: "Ari exhausted its bounded work budget",
  negative_feedback: "The user corrected Ari",
  intent_mismatch: "Ari pursued the wrong goal",
  presentation_defect: "Ari emitted a presentation defect",
  turn_failed: "Ari failed to finish the turn",
  stream_correction: "Ari corrected text after streaming began",
  action_continuation_failed: "Ari's action continuation failed",
  routing_capped: "Ari's requested route was budget-capped",
  answer_shape_repaired: "Ari's answer needed a shape repair",
  raw_code_in_reply: "Ari's reply showed a raw code or value",
  raw_code_in_card: "Ari's card showed a raw code or value",
  form_reply: "Ari asked for a form of fields instead of one question",
  brand_question_in_scope: "Ari asked which brand while one was selected",
  claim_check_unverified: "Ari's fact check did not finish",
  brand_scope_repaired: "Ari's brand question needed a repair",
  prose_codes_stripped: "Ari's reply had engine codes removed",
  self_correction: "Ari corrected itself inside a reply",
  figure_corrected: "Ari's figure was corrected by the fact check",
  claim_replaced: "The claim check replaced a sentence of Ari's reply",
  claim_removed: "The claim check removed a sentence of Ari's reply",
  truth_removed: "The truth check removed or changed a sentence of Ari's reply",
  reply_revised: "Ari rewrote its reply once from the checked facts",
  revise_skipped_budget: "Ari had no time left to rewrite a flagged reply",
  revise_failed: "Ari's rewrite of a flagged reply did not pass the check",
};

function stableGapHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function inferAriCapabilityGap(userText: string): {
  capabilityKey: string;
  title: string;
  description: string;
  exampleRequest: string;
} {
  const sanitized = sanitizeAriText(userText).text.slice(0, 800);
  const request = normalized(sanitized);
  const known: Array<[RegExp, string, string]> = [
    [
      /\b(instagram|tiktok|youtube|twitter|social profile|social media)\b/,
      "research.public_social",
      "Read and compare public social profiles",
    ],
    [
      /\b(browser|research|website|web page|online|public document)\b/,
      "research.public_web",
      "Research the public web with citations",
    ],
    [
      /\b(voice note|audio|video|flyer|document|pdf|image)\b/,
      "media.multimodal_intake",
      "Understand supplied media and documents",
    ],
    [
      /\b(onboard|set up my business|launch my business|launch my brand)\b/,
      "onboarding.end_to_end",
      "Complete host onboarding from supplied materials",
    ],
  ];
  const match = known.find(([pattern]) => pattern.test(request));
  const capabilityKey = match?.[1] ?? `request.${stableGapHash(request)}`;
  const title = match?.[2] ??
    "Support a repeated host request Ari cannot complete";
  return {
    capabilityKey,
    title,
    description:
      "Observed when Ari explicitly reported that the requested capability was unavailable.",
    exampleRequest: sanitized,
  };
}

function severityFor(
  signals: readonly AriQualitySignal[],
): "low" | "medium" | "high" | "critical" {
  if (
    signals.includes("unverified_claim") ||
    signals.includes("claim_check_unverified") ||
    signals.includes("raw_code_in_card") ||
    signals.includes("brand_question_in_scope") ||
    signals.includes("self_correction")
  ) return "high";
  if (
    signals.includes("tool_failure") || signals.includes("repeated_request") ||
    signals.includes("loop_budget_exhausted") ||
    signals.includes("turn_failed") ||
    signals.includes("intent_mismatch") ||
    signals.includes("stream_correction") ||
    signals.includes("action_continuation_failed")
  ) return "high";
  if (
    signals.includes("generic_error") ||
    signals.includes("unsupported_capability") ||
    signals.includes("figure_corrected") ||
    signals.includes("revise_failed") ||
    signals.includes("revise_skipped_budget")
  ) return "medium";
  return "low";
}

export async function recordAriTrainingTurn(
  client: SupabaseClient,
  input: AriQualityInput,
): Promise<
  {
    trainingTurnId: string | null;
    caseId: string | null;
    signals: AriQualitySignal[];
  }
> {
  const user = sanitizeAriText(input.userText).text;
  const assistant = sanitizeAriText(input.assistantText).text;
  const trace = sanitizeAriValue(input.toolTrace ?? []);
  const signals = detectAriQualitySignals(input);
  const capabilityGap = signals.includes("unsupported_capability")
    ? inferAriCapabilityGap(input.userText)
    : null;
  const { data: turn, error: turnError } = await client.from(
    "ari_training_turns",
  ).insert({
    archive_conversation_key: input.conversationId,
    source_user_id: input.userId,
    source_conversation_id: input.conversationId,
    source_user_message_id: input.userMessageId ?? null,
    source_assistant_message_id: input.assistantMessageId ?? null,
    sanitized_user_text: user,
    sanitized_assistant_text: assistant,
    sanitized_tool_trace: trace,
    prompt_version: input.promptVersion ?? null,
    model_version: input.modelVersion ?? null,
    capability_ids: input.capabilityIds ?? [],
    signal_codes: signals,
    latency_ms: input.latencyMs ?? null,
    input_tokens: input.inputTokens ?? null,
    output_tokens: input.outputTokens ?? null,
    cached_input_tokens: input.cachedInputTokens ?? null,
    thinking_tokens: input.thinkingTokens ?? null,
    model_calls: input.modelCalls ?? null,
    estimated_cost_micros: input.estimatedCostMicros ?? null,
    route_tier: input.routeTier ?? null,
    stream_mode: input.streamMode ?? null,
    runtime_keys: input.runtimeKeys ?? [],
    phase_ms: input.phaseMs ?? {},
    first_progress_ms: input.firstProgressMs ?? null,
    first_text_ms: input.firstTextMs ?? null,
    complete_ms: input.completeMs ?? null,
    pricing_version: input.pricingVersion ?? null,
    attempt_status: input.attemptStatus ?? null,
    answer_ready_ms: input.answerReadyMs ?? null,
    first_word_shown_ms: input.firstWordShownMs ?? null,
    pace_tier: input.paceTier ?? null,
    held_ms: input.heldMs ?? 0,
  }).select("id").maybeSingle();
  if (turnError) {
    console.error(
      "[ari-quality] training turn insert failed",
      turnError.message,
    );
    return { trainingTurnId: null, caseId: null, signals };
  }
  const trainingTurnId = typeof turn?.id === "string" ? turn.id : null;
  if (signals.length === 0) return { trainingTurnId, caseId: null, signals };

  const title = SIGNAL_TITLE[signals[0]];
  const { data: qualityCase, error: caseError } = await client.from(
    "ari_quality_cases",
  ).insert({
    training_turn_id: trainingTurnId,
    source_user_id: input.userId,
    source_conversation_id: input.conversationId,
    title,
    redacted_summary: `${
      sanitizeAriText(input.userText).text.slice(0, 320)
    } — ${sanitizeAriText(input.assistantText).text.slice(0, 520)}`,
    sanitized_transcript: [
      { role: "user", text: user },
      { role: "assistant", text: assistant },
    ],
    signal_codes: signals,
    severity: severityFor(signals),
    tool_names: (input.toolTrace ?? []).map((entry) =>
      typeof entry === "object" && entry && "tool" in entry
        ? String((entry as { tool: unknown }).tool)
        : ""
    ).filter(Boolean),
    error_codes: input.errorCodes ?? [],
    capability_id: capabilityGap?.capabilityKey ?? null,
  }).select("id").maybeSingle();
  if (caseError) {
    console.error(
      "[ari-quality] quality case insert failed",
      caseError.message,
    );
  }
  const caseId = typeof qualityCase?.id === "string" ? qualityCase.id : null;
  if (capabilityGap) {
    const { error: gapError } = await client.rpc(
      "ari_record_capability_gap",
      {
        p_capability_key: capabilityGap.capabilityKey,
        p_title: capabilityGap.title,
        p_description: capabilityGap.description,
        p_example_request: capabilityGap.exampleRequest,
      },
    );
    if (gapError) {
      console.error(
        "[ari-quality] capability gap upsert failed",
        gapError.message,
      );
    }
  }
  return { trainingTurnId, caseId, signals };
}
