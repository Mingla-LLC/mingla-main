// #4599 W1 tester adversarial (L3). Angles the implementor's tests do not
// cover: how ariAbortCode classifies signal trees that real callers build
// (a Stop through the attempt controller under a deadline-marked turn
// signal; the claim check's own controller; a router share under a live
// turn), and grader inputs that must stay silent (card ids, payloads and
// routes; claim checks that were not wanted or passed).

import { assertEquals } from "jsr:@std/assert@1";
import {
  ariAbortCode,
  linkAriSignal,
  markAriSignalDeadline,
} from "../ariModelDeadline.ts";
import { ariAttemptController } from "../ariProviderCommon.ts";
import { ariRouteErrorKind } from "../agentGemini.ts";
import {
  ariClaimCheckUnverified,
  ariQualityTrace,
  ariRenditionVisibleText,
  detectAriQualitySignals,
} from "../agentQuality.ts";

function turnSignal(
  ms: number,
): { controller: AbortController; signal: AbortSignal } {
  const controller = new AbortController();
  markAriSignalDeadline(controller.signal, Date.now() + ms);
  return { controller, signal: controller.signal };
}

Deno.test("Stop through the attempt controller is 'aborted', never 'deadline', under a deadline-marked turn", () => {
  const turn = turnSignal(60_000);
  const share = AbortSignal.timeout(60_000);
  const router = linkAriSignal(
    AbortSignal.any([turn.signal, share]),
    turn.signal,
  );
  const attempt = ariAttemptController(router);
  attempt.abort(new Error("host pressed Stop"));
  assertEquals(attempt.signal.aborted, true);
  assertEquals(ariAbortCode(attempt.signal), "aborted");
  assertEquals(
    ariRouteErrorKind(new Error("plain"), attempt.signal),
    "aborted",
  );
});

Deno.test("the turn's own deadline firing is 'deadline' through router and attempt links", () => {
  const turn = turnSignal(1);
  const router = linkAriSignal(
    AbortSignal.any([turn.signal, AbortSignal.timeout(60_000)]),
    turn.signal,
  );
  const attempt = ariAttemptController(router);
  turn.controller.abort(new DOMException("turn budget", "TimeoutError"));
  assertEquals(ariAbortCode(attempt.signal), "deadline");
  // A provider error kind always wins over the signal.
  assertEquals(
    ariRouteErrorKind({ kind: "rate_limit" }, attempt.signal),
    "rate_limit",
  );
});

Deno.test("a router share that times out while the turn is still live is 'timeout'", async () => {
  const turn = turnSignal(60_000);
  const share = AbortSignal.timeout(5);
  const router = linkAriSignal(
    AbortSignal.any([turn.signal, share]),
    turn.signal,
  );
  const attempt = ariAttemptController(router);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assertEquals(turn.signal.aborted, false);
  assertEquals(ariAbortCode(attempt.signal), "timeout");
});

Deno.test("the claim check's bare controller.abort() is classed 'deadline'", () => {
  const check = turnSignal(4_000);
  check.controller.abort();
  const router = linkAriSignal(
    AbortSignal.any([check.signal, AbortSignal.timeout(60_000)]),
    check.signal,
  );
  assertEquals(ariAbortCode(router), "deadline");
});

Deno.test("a signal that never fired gives 'unknown', not a guessed timeout", () => {
  assertEquals(
    ariRouteErrorKind(new Error("x"), new AbortController().signal),
    "unknown",
  );
  assertEquals(ariRouteErrorKind(undefined, undefined), "unknown");
});

Deno.test("claim checks that were not wanted or passed are never 'unverified'", () => {
  assertEquals(
    ariClaimCheckUnverified({ source: "fallback", reason: "not_wanted" }),
    false,
  );
  assertEquals(
    ariClaimCheckUnverified({ source: "model", reason: "ok" }),
    false,
  );
  assertEquals(
    ariClaimCheckUnverified({ source: "fallback", reason: "deadline" }),
    true,
  );
});

Deno.test("card grading reads visible words only: ids, routes and payloads never raise raw_code_in_card", () => {
  const rendition = {
    rendition_id: "r_list_events_v2",
    kind: "event_list",
    blocks: [{
      title: "Your events",
      items: [{
        id: "11111111-2222-4333-8444-555555555555",
        label: "Harmattan Rooftop",
        value: "Sat 12 Dec, 8pm Lagos time",
        route: "/event/harmattan-rooftop-2026/edit",
        actions: [{
          payload: { status: "brand_admin", slug: "harmattan-rooftop-2026" },
        }],
      }],
    }],
  };
  const visible = ariRenditionVisibleText(rendition);
  assertEquals(visible.includes("Harmattan Rooftop"), true);
  assertEquals(
    visible.some((t) => t.includes("harmattan-rooftop-2026")),
    false,
  );
  const signals = detectAriQualitySignals(
    {
      userId: "u",
      conversationId: "c",
      userText: "list my events",
      assistantText: "Here are your events.",
      toolTrace: ariQualityTrace([], [{ tool: "list_events", elapsedMs: 12 }]),
      renditionText: visible,
      activeBrandSet: true,
    } as Parameters<typeof detectAriQualitySignals>[0],
  );
  assertEquals(signals.includes("raw_code_in_card"), false);
  assertEquals(signals.includes("brand_question_in_scope"), false);
});

Deno.test("the merged trace carries tool names and error codes only, never read results", () => {
  const trace = ariQualityTrace(undefined, [
    { tool: "get_event_settings", error: { code: "NOT_FOUND" }, elapsedMs: 7 },
  ]);
  assertEquals(trace, [{
    tool: "get_event_settings",
    outcome: "failed",
    error_code: "NOT_FOUND",
    elapsed_ms: 7,
  }]);
});
