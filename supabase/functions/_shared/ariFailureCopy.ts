/** Server-owned, owner-safe copy for durable Ari failure replies. */
import { emitOwnerText } from "./ariOwnerEmit.ts";
import { toolOwnerCopy } from "./ariPresentation/toolLabels.ts";

export type AriFailureClass =
  | "model_unavailable"
  | "timeout"
  | "tool_failed"
  | "permission"
  | "not_found"
  | "invalid_input"
  | "rate_limited"
  | "internal";

export interface AriFailureReply {
  text: string;
  structured: {
    failure: {
      v: 1;
      class: AriFailureClass;
      retryable: boolean;
      changed_anything: boolean;
    };
  };
}

/**
 * #4711 — codes whose failure is partial: something WAS saved, so the generic
 * "Nothing was changed" sentence would be false. Each carries its own owner
 * sentence and is never offered as a retry.
 */
const PARTIAL_FAILURE_COPY: Readonly<
  Record<string, { class: AriFailureClass; text: string }>
> = Object.freeze({
  NIGERIA_PAYMENTS_NOT_READY: {
    class: "tool_failed",
    text:
      "Nigeria is saved as the bank country, but online payments for this brand aren't ready yet. Mingla has been told and will fix it.",
  },
  NIGERIA_PAYOUTS_NEED_OWNER: {
    class: "permission",
    text:
      "Nigeria is saved as the bank country, but you can't turn on Nigerian payments for this brand. Ask a brand owner or admin to set the bank country.",
  },
});

function partialFailure(
  errorCode: string,
): { class: AriFailureClass; text: string } | null {
  const code = String(errorCode ?? "").toUpperCase();
  return Object.hasOwn(PARTIAL_FAILURE_COPY, code)
    ? PARTIAL_FAILURE_COPY[code]
    : null;
}

export function ariFailureClass(errorCode: string): AriFailureClass {
  const partial = partialFailure(errorCode);
  if (partial) return partial.class;
  const code = String(errorCode ?? "").toUpperCase();
  if (/RATE_LIMIT|TOO_MANY/.test(code)) return "rate_limited";
  if (/TIMEOUT|DEADLINE/.test(code)) return "timeout";
  if (/MODEL|GEMINI|PROVIDER|ACCEPTED_RESPONSE_FAILED/.test(code)) {
    return "model_unavailable";
  }
  if (/CHECK_UNAVAILABLE|DEPENDENCY_UNAVAILABLE/.test(code)) {
    return "tool_failed";
  }
  if (/FORBIDDEN|PERMISSION|OWNERSHIP|ROLE|ACCESS_DENIED/.test(code)) {
    return "permission";
  }
  if (/NOT_FOUND|MISSING/.test(code)) return "not_found";
  if (/INVALID|BAD_REQUEST|SCHEMA|ARG|REQUIRED/.test(code)) {
    return "invalid_input";
  }
  if (/TOOL|EDGE|RPC|EXECUTION|DOMAIN_REFUSED/.test(code)) {
    return "tool_failed";
  }
  return "internal";
}

function failureText(
  failureClass: AriFailureClass,
  toolName?: string,
  resetAt?: string,
): string {
  switch (failureClass) {
    case "model_unavailable":
      return "I couldn't finish that just now. Nothing was changed. Try again in a moment.";
    case "timeout":
      return "I ran out of time before I could finish that. Nothing was changed. Try again.";
    case "tool_failed": {
      const step = toolName ? toolOwnerCopy(toolName).title : "that change";
      return `I couldn't finish ${step.toLowerCase()}. Nothing was changed. Review the details and try again.`;
    }
    case "permission":
      return "You don't have access to change that on this brand. An owner or admin can.";
    case "not_found":
      return "I couldn't find the item you asked for. Nothing was changed. Check the name and try again.";
    case "invalid_input":
      return "I couldn't use one of those details. Nothing was changed. Check it and try again.";
    case "rate_limited":
      return resetAt
        ? `Ari is busy right now. Try again after ${resetAt}. Nothing was changed.`
        : "Ari is busy right now. Nothing was changed. Try again shortly.";
    case "internal":
    default:
      return "I couldn't finish that request. Nothing was changed. Try again shortly.";
  }
}

export function buildAriFailureReply(input: {
  errorCode: string;
  toolName?: string;
  resetAt?: string;
  changedAnything?: boolean;
}): AriFailureReply {
  const failureClass = ariFailureClass(input.errorCode);
  const partial = partialFailure(input.errorCode);
  const changedAnything = partial !== null || input.changedAnything === true;
  return {
    text: emitOwnerText(
      "failure",
      partial?.text ?? failureText(
        failureClass,
        input.toolName,
        input.resetAt,
      ),
      { surface: "failure_reply" },
    ),
    structured: {
      failure: {
        v: 1,
        class: failureClass,
        retryable: partial === null && [
          "model_unavailable",
          "timeout",
          "tool_failed",
          "rate_limited",
          "internal",
        ].includes(failureClass),
        changed_anything: changedAnything,
      },
    },
  };
}
