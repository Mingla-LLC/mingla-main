/**
 * Issue #2060 — request-scoped Ari envelope responders for hot-path functions.
 *
 * Uses AsyncLocalStorage so concurrent requests cannot share correlation state.
 * Domain payloads stay nested under `data`; error copy is registry-owned.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { corsHeaders } from "./cors.ts";
import {
  AriEnvelopeContext,
  AriErrorCode,
  AriOperationState,
  AriTelemetryPhase,
  buildAriTelemetryEvent,
  emitAriTelemetry,
  errorEnvelope,
  mapLegacyAriErrorCode,
  resolveReleaseAttestation,
  resolveRequestId,
  successCodeForDomainKind,
  successEnvelope,
  userMessageForSuccessCode,
} from "./agentReliability.ts";

interface AriRequestState {
  context: AriEnvelopeContext;
  startedAt: number;
  tenantRef: string | null;
  capabilityId: string | null;
  attempt: number;
  qualitySignals: Set<AriRuntimeQualitySignalCode>;
  /** The non-default model that wrote this request's latest answer, if any. */
  answerModel: string | null;
  /** #4599 R4: fixes the rewrite step made (or lines it had to leave out). */
  replyFixes: AriReplyFix[];
  /** #4599 R3: the latest answer's read scope, when it was partial. */
  replyScope: AriReplyScope | null;
  /** #4599 card spec: records this turn read that have a Host screen. */
  replyLinkTargets: Array<{ name: string; path: string }>;
}

export type AriRuntimeQualitySignalCode =
  | "stream_correction"
  | "action_continuation_failed"
  | "routing_capped"
  | "answer_shape_repaired"
  // #4599 W1: the claim check fell back (timeout, error, invalid, deadline).
  | "claim_check_unverified"
  // #4599 W3: a "which brand" sentence was removed while a brand was set.
  | "brand_scope_repaired"
  // #4599 rework (gate P2-1): engine codes were removed from a reply.
  | "prose_codes_stripped"
  // #4599 follow-up (spec §4.3): the fact check corrected or removed a count.
  | "figure_corrected"
  // #4599 R0 (I-ARI-ONE-CHECKED-ANSWER): every edit to a reply is counted.
  | "claim_replaced"
  | "claim_removed"
  | "truth_removed"
  | "reply_revised"
  | "revise_skipped_budget"
  | "revise_failed";

/** #4599 R2/R4: what the rewrite step fixed or left out, for the work trail. */
export interface AriReplyFix {
  label: string;
  kind: "fixed" | "left_out";
}

/** #4599 R3: the brands a turn's reads covered, when fewer than the host has. */
export interface AriReplyScope {
  checked: string[];
  total: number;
  message: string;
}

const ariRequestStore = new AsyncLocalStorage<AriRequestState>();

function requireState(): AriRequestState {
  const state = ariRequestStore.getStore();
  if (!state) {
    throw new TypeError("ari_request_context_missing");
  }
  return state;
}

export function runWithAriRequest<T>(
  init: {
    requestIdHeader?: string | null;
    clientTurnId?: string | null;
    executionId?: string | null;
  },
  fn: () => T | Promise<T>,
): T | Promise<T> {
  const state: AriRequestState = {
    context: {
      requestId: resolveRequestId(init.requestIdHeader),
      clientTurnId: init.clientTurnId ?? null,
      executionId: init.executionId ?? null,
      release: resolveReleaseAttestation(),
    },
    startedAt: Date.now(),
    tenantRef: null,
    capabilityId: null,
    attempt: 1,
    qualitySignals: new Set(),
    answerModel: null,
    replyFixes: [],
    replyScope: null,
    replyLinkTargets: [],
  };
  return ariRequestStore.run(state, fn);
}

/**
 * #4599 R4: record what the latest answer's rewrite fixed or left out. Each
 * answer replaces the previous one's notes (a turn emits one answer). Outside
 * a request this is a no-op, so helpers stay callable from tests.
 */
export function noteAriReplyFixes(fixes: readonly AriReplyFix[]): void {
  const state = ariRequestStore.getStore();
  if (state) state.replyFixes = fixes.slice(0, 6).map((fix) => ({ ...fix }));
}

/**
 * #4599 card spec: the records this turn's reads returned that have their own
 * Host screen; the reply links its first mention of each. Adds to earlier
 * notes of the same request (a turn may read more than once).
 */
export function noteAriReplyLinkTargets(
  targets: ReadonlyArray<{ name: string; path: string }>,
): void {
  const state = ariRequestStore.getStore();
  if (!state) return;
  const seen = new Set(
    state.replyLinkTargets.map((target) => `${target.name}|${target.path}`),
  );
  for (const target of targets) {
    const key = `${target.name}|${target.path}`;
    if (seen.has(key) || state.replyLinkTargets.length >= 400) continue;
    seen.add(key);
    state.replyLinkTargets.push({ name: target.name, path: target.path });
  }
}

/** #4599 R3: record the latest answer's partial read scope (null clears it). */
export function noteAriReplyScope(scope: AriReplyScope | null): void {
  const state = ariRequestStore.getStore();
  if (state) state.replyScope = scope;
}

/** #4599 R3/R4: the notes the answer's assistant row carries. */
export function currentAriReplyNotes(): {
  fixes: AriReplyFix[];
  scope: AriReplyScope | null;
  linkTargets: Array<{ name: string; path: string }>;
} {
  const state = ariRequestStore.getStore();
  return {
    fixes: state ? [...state.replyFixes] : [],
    scope: state?.replyScope ?? null,
    linkTargets: state ? [...state.replyLinkTargets] : [],
  };
}

/** Add a deterministic runtime repair/fallback to this request's archive. */
export function noteAriRuntimeQualitySignal(
  signal: AriRuntimeQualitySignalCode,
): void {
  requireState().qualitySignals.add(signal);
}

/**
 * Record which model wrote the latest answer in this request (#4599 multi-
 * model). Null means Ari's configured default model answered. Outside a
 * request this is a no-op, so helpers stay callable from tests.
 */
export function noteAriAnswerModel(model: string | null): void {
  const state = ariRequestStore.getStore();
  if (state) state.answerModel = model;
}

/** The model noted by noteAriAnswerModel, or null for the default model. */
export function currentAriAnswerModel(): string | null {
  return ariRequestStore.getStore()?.answerModel ?? null;
}

export function currentAriRuntimeQualitySignals(): AriRuntimeQualitySignalCode[] {
  return [...requireState().qualitySignals];
}

export function updateAriRequest(patch: {
  clientTurnId?: string | null;
  executionId?: string | null;
  tenantRef?: string | null;
  capabilityId?: string | null;
  attempt?: number;
}): AriEnvelopeContext {
  const state = requireState();
  if (patch.clientTurnId !== undefined) {
    state.context.clientTurnId = patch.clientTurnId;
  }
  if (patch.executionId !== undefined) {
    state.context.executionId = patch.executionId;
  }
  if (patch.tenantRef !== undefined) state.tenantRef = patch.tenantRef;
  if (patch.capabilityId !== undefined) {
    state.capabilityId = patch.capabilityId;
  }
  if (patch.attempt !== undefined) {
    state.attempt = Math.max(1, Math.floor(patch.attempt));
  }
  return state.context;
}

export function currentAriContext(): AriEnvelopeContext {
  return requireState().context;
}

export function emitAriPhase(
  phase: AriTelemetryPhase,
  options: {
    operationState?: AriOperationState;
    errorCode?: AriErrorCode | null;
    durationMs?: number | null;
  } = {},
): void {
  const state = requireState();
  emitAriTelemetry(buildAriTelemetryEvent({
    phase,
    context: state.context,
    tenantRef: state.tenantRef,
    capabilityId: state.capabilityId,
    attempt: state.attempt,
    operationState: options.operationState,
    durationMs: options.durationMs === undefined
      ? Date.now() - state.startedAt
      : options.durationMs,
    errorCode: options.errorCode ?? null,
  }));
}

export function ariJsonResponse(
  status: number,
  body: { kind: string } & Record<string, unknown>,
): Response {
  const state = requireState();
  if (body.kind === "error") {
    return ariErrorResponse(
      status,
      typeof body.code === "string" ? body.code : "INTERNAL",
      typeof body.message === "string" ? body.message : "error",
      {
        retry_after_seconds: typeof body.retry_after_seconds === "number"
          ? body.retry_after_seconds
          : undefined,
      },
    );
  }
  if (
    typeof body.pending_action_id === "string" &&
    state.context.executionId == null
  ) {
    state.context.executionId = body.pending_action_id;
  }
  const code = successCodeForDomainKind(body.kind);
  if (body.kind === "pending_action") {
    emitAriPhase("proposal_committed", { operationState: "pending" });
  }
  const envelope = successEnvelope(state.context, {
    code,
    userMessage: userMessageForSuccessCode(code, {
      followup_text: body.followup_text,
      text: body.text,
    }),
    operationState: code === "CANONICAL_READBACK_MATCHED"
      ? "executed"
      : code === "ACTION_CANCELLED"
      ? "cancelled"
      : code === "EXECUTION_IN_PROGRESS"
      ? "executing"
      : "pending",
    data: body,
  });
  emitAriPhase("response", { operationState: envelope.operation_state });
  return new Response(JSON.stringify(envelope), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function ariErrorResponse(
  _status: number,
  legacyCode: string,
  _message: string,
  recovery?: {
    retry_after_seconds?: number;
    cooldown_until?: string;
    taken_over_by?: string;
  },
): Response {
  const state = requireState();
  const code = mapLegacyAriErrorCode(legacyCode);
  const { status, body } = errorEnvelope(state.context, code, {
    retryAfterSeconds: recovery?.retry_after_seconds,
    takenOverBy: recovery?.taken_over_by,
  });
  // Registry uses 0 for client-only OFFLINE; never emit that from the edge.
  const httpStatus = status > 0 ? status : 503;
  emitAriPhase("response", {
    operationState: body.operation_state,
    errorCode: code,
  });
  emitAriPhase("terminal", {
    operationState: body.operation_state,
    errorCode: code,
  });
  return new Response(JSON.stringify(body), {
    status: httpStatus,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// #4764 W1: the request's refusal (the code and a safe reason an
// errorResponse exit carried), kept per request so the TURN_ABORTED guard
// can record the real code. Request-scoped through the request store.
export interface AriTurnRefusal {
  code: string;
  status: number;
  reason: string;
}

const ariTurnRefusals = new WeakMap<AriRequestState, AriTurnRefusal>();

/** Record this request's refusal. Outside a request it is a no-op. */
export function noteAriTurnRefusal(refusal: AriTurnRefusal): void {
  const state = ariRequestStore.getStore();
  if (state) ariTurnRefusals.set(state, refusal);
}

/** The refusal noted in this request, or null. */
export function currentAriTurnRefusal(): AriTurnRefusal | null {
  const state = ariRequestStore.getStore();
  return state ? ariTurnRefusals.get(state) ?? null : null;
}
