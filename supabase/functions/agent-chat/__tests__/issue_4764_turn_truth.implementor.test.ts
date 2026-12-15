// MINGLA-INVARIANT: I-4764-REFUSAL-TRUTH | issue #4764 | A refused claimed turn records its real code server-side and logs a safe reason; the host keeps the registry copy.

import {
  assert,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

const source = await Deno.readTextFile(
  new URL("../index.ts", import.meta.url),
);

function between(start: string, end: string): string {
  const from = source.indexOf(start);
  assert(from >= 0, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert(to > from, `missing ${end}`);
  return source.slice(from, to);
}

Deno.test("#4764 W1.1 errorResponse logs code, status and a safe reason only", () => {
  const body = between(
    "function errorResponse(",
    "function assertCreateEssentials(",
  );
  assertStringIncludes(body, "safeRefusalReason(message)");
  assertStringIncludes(body, "noteAriTurnRefusal({ code, status, reason })");
  assertStringIncludes(
    body,
    "JSON.stringify({ code, status, reason })",
  );
  // The host body is still the registry's (message is not echoed).
  assertStringIncludes(
    body,
    "ariErrorResponse(status, code, message, recovery)",
  );
});

Deno.test("#4764 W1.2 the finally guard records the refusal's real code", () => {
  const guard = between("if (executionOwned) {", "if (!failed) {");
  // #4599 (P1): then a thrown error's real code, then the catch-all.
  assertStringIncludes(
    guard,
    "errorCode: currentAriTurnRefusal()?.code ?? turnThrownCode ??",
  );
  assertStringIncludes(guard, 'replyErrorCode: turnThrownCode ?? "TURN_ABORTED"');
  const fail = between(
    "async function failAttempt(",
    "const assistantMessageId",
  );
  assertStringIncludes(fail, "args.replyErrorCode ?? args.errorCode");
});

Deno.test("#4764 W1.3/W2.2/W3 continuation: declared reads, provider reason, kind copy", () => {
  const region = between(
    'if (answerIssue === "ACTION_ENDED_ON_READ") {',
    "if (answerIssue) {",
  );
  assertStringIncludes(region, "continuationToolSet(");
  assertStringIncludes(region, "continuationTools.tools");
  assertStringIncludes(region, "continuationTools.allowedFunctionNames");
  assertStringIncludes(region, "geminiErrorSummary(");
  assertStringIncludes(region, "provider_status");
  // I-ARI-HINT-READ-NEVER-FORCES-WRITE: the kind copy only for a real write ask.
  assertStringIncludes(region, "continuationFailureText(");
  assertStringIncludes(region, "hostAsksForWrite(semanticMessage)");
  assert(!region.includes('"Which event should I use for this change?"'));
});

Deno.test("#4764 W2.1 both proposal paths check create essentials", () => {
  const calls = source.split("assertCreateEssentials(").length - 1;
  // One definition plus the loop path and the single-call path.
  assert(calls >= 3, `expected 3 occurrences, saw ${calls}`);
});

Deno.test("#4764 W1.5 a setup that cannot start logs why and asks for essentials", () => {
  const region = between(
    "const commitModelFlowStart = async (",
    'classification: "flow_start_unavailable"',
  );
  assertStringIncludes(region, '"[agent-chat] flow_start_unavailable"');
  assertStringIncludes(region, "flowStartUnavailableReason({");
  assertStringIncludes(region, "flowStartUnavailableText(rawArgs)");
});
