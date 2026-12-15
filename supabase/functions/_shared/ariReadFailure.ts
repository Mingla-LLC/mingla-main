/**
 * Issue #4599 (P1) — a failed read is an observation, not the end of a turn.
 *
 * Production: on the single-read path a typed read error (INVALID_ARGS for a
 * misspelt event, BRAND_ACCESS_DENIED) returned an error response. Nothing
 * was committed there, so the turn's guard stored TURN_ABORTED and the host
 * got "I couldn't finish that request". The model never saw the failure, and
 * the real code was lost.
 *
 * Now the failure goes back to the model as a failed tool row
 * ({outcome: "failed", code, user_reason}); its follow-up explains it, and
 * `buildAriFailureReply` is the floor when the follow-up has nothing to say.
 * Failure replies also stay in history replay, so the next turn knows the
 * last one failed.
 */

import { buildAriFailureReply } from "./ariFailureCopy.ts";
import { type AriNextStep, ToolError } from "./agentToolHelpers.ts";

export interface AriFailedReadRow {
  tool_name: string;
  outcome: "failed";
  code: string;
  user_reason: string;
  next_step: AriNextStep | null;
}

/** The tool row stored and shown to the model for a failed read. */
export function ariFailedReadRow(
  toolName: string,
  error: ToolError,
): AriFailedReadRow {
  return {
    tool_name: toolName,
    outcome: "failed",
    code: error.code,
    user_reason: error.user_reason,
    next_step: error.next_step,
  };
}

/** Read errors that end the turn on their own rather than reach the model. */
const TURN_ENDING_READ_CODES: ReadonlySet<string> = new Set([
  "TURN_STOPPED",
  "TASK_RECOVERY_REQUIRED",
]);

/** True when a typed read error should go back to the model as an observation. */
export function ariReadErrorReachesModel(error: unknown): error is ToolError {
  return error instanceof ToolError && !TURN_ENDING_READ_CODES.has(error.code);
}

/**
 * The reply for a failed read: the model's own explanation when it gave
 * one, otherwise the failure copy for the real code (never the generic
 * "couldn't finish that request" for a known code).
 */
export function ariFailedReadReply(input: {
  followupText: string | null | undefined;
  errorCode: string;
  toolName: string;
}): string {
  const text = input.followupText?.trim() ?? "";
  if (text) return text;
  return buildAriFailureReply({
    errorCode: input.errorCode,
    toolName: input.toolName,
  }).text;
}

/**
 * The code a turn that threw should be stored under: a typed tool error's
 * own code, a model provider failure as MODEL_UNAVAILABLE (MODEL_TIMEOUT for
 * a timeout), or null when the error carries nothing better than the
 * catch-all.
 */
export function ariThrownTurnCode(error: unknown): string | null {
  if (error instanceof ToolError) return error.code;
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "MODEL_TIMEOUT";
  }
  const kind = (error as { kind?: unknown } | null)?.kind;
  if (
    typeof kind === "string" &&
    ["http", "malformed", "empty", "schema", "config", "unsupported_input"]
      .includes(kind)
  ) return "MODEL_UNAVAILABLE";
  return null;
}

/**
 * I-ARI-FAILURE-REPLY-REPLAYS (#4599, declared in its test): A server-written failure reply (content.structured.failure v1, committed by commit_agent_chat_failure_turn under the turn's prompt version) is replayed into the model's history alongside tenant-v1 rows, so the next turn knows its last turn failed; any other non-tenant-v1 row still never crosses the model boundary.
 */
export function ariHistoryRowReplays(
  row: { role?: unknown; prompt_version?: unknown; content?: unknown },
  trustedPromptVersion: string,
): boolean {
  if (row.prompt_version === trustedPromptVersion) return true;
  return ariFailureReplyReplays(row);
}

/** The non-tenant-v1 half of ariHistoryRowReplays: a server-written failure reply. */
export function ariFailureReplyReplays(
  row: { role?: unknown; prompt_version?: unknown; content?: unknown },
): boolean {
  if (row.role !== "assistant") return false;
  if (
    typeof row.prompt_version !== "string" ||
    !/^v\d+$/.test(row.prompt_version)
  ) return false;
  const content = row.content as
    | { text?: unknown; structured?: { failure?: { v?: unknown } } }
    | null
    | undefined;
  return content?.structured?.failure?.v === 1 &&
    typeof content.text === "string" && content.text.trim().length > 0;
}
