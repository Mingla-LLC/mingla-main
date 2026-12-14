// #4847 outreach-runner (Spec 5/8 E10, steps b to d) — implementor suite.
// MINGLA-INVARIANT: I-OUTREACH-RUNNER-STEP-ISOLATION | issue #4847 | each runner step is its own rpc call; a failing step never stops the next.
// Hermetic: the real runner over a scripted step client and a scripted caller check.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { RUNNER_STEPS, type RunnerStep, runRunner } from "./runner.ts";

function req(method = "POST", auth = "Bearer service-key"): Request {
  return new Request("https://example.test/functions/v1/outreach-runner", {
    method,
    headers: { authorization: auth },
    body: method === "POST" ? "{}" : undefined,
  });
}

function deps(
  answer: (
    step: RunnerStep,
  ) => { data: unknown; error: { message?: string } | null } | "throw",
  calls: RunnerStep[] = [],
  logs: string[] = [],
) {
  return {
    authorized: (a: string | null) =>
      Promise.resolve(a === "Bearer service-key"),
    runStep: (step: RunnerStep) => {
      calls.push(step);
      const r = answer(step);
      if (r === "throw") return Promise.reject(new Error("network down"));
      return Promise.resolve(r);
    },
    log: (l: string) => logs.push(l),
  };
}

Deno.test("only the scheduled caller may run it", async () => {
  const calls: RunnerStep[] = [];
  const res = await runRunner(
    req("POST", "Bearer someone-else"),
    deps(() => ({ data: {}, error: null }), calls),
  );
  assertEquals(res.status, 401);
  assertEquals((await res.json()).code, "unauthorized");
  assertEquals(calls.length, 0);
});

Deno.test("POST only", async () => {
  const res = await runRunner(
    req("GET"),
    deps(() => ({ data: {}, error: null })),
  );
  assertEquals(res.status, 405);
});

Deno.test("runs steps (a) to (i) in order, one call each (#4847 M6 adds (a), P5 E11 adds (e), B2 adds (f) setup reminders, M42 adds (g) next actions and (h) escalate, M43 adds (i) round emails before the next actions)", async () => {
  const calls: RunnerStep[] = [];
  const res = await runRunner(
    req(),
    deps(
      (s) => ({ data: { step: s, done: s === "unpark" ? 2 : 0 }, error: null }),
      calls,
    ),
  );
  assertEquals(res.status, 200);
  assertEquals(calls, ["automations", "unpark", "a_leads", "stale_answers", "qualified_leads", "setup_reminders", "round_emails", "next_actions", "escalate"]);
  assertEquals([...RUNNER_STEPS], calls);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.steps[1], { step: "unpark", ok: true, done: 2 });
});

Deno.test("switched off: every step reports skipped, nothing fails", async () => {
  const res = await runRunner(
    req(),
    deps((s) => ({ data: { step: s, skipped: "off" }, error: null })),
  );
  assertEquals(res.status, 200);
  const body = await res.json();
  assert(body.steps.every((s: { skipped?: string }) => s.skipped === "off"));
});

Deno.test("a failing step is recorded and the next steps still run", async () => {
  const calls: RunnerStep[] = [];
  const logs: string[] = [];
  const res = await runRunner(
    req(),
    deps(
      (s) =>
        s === "unpark"
          ? { data: null, error: { message: "boom +2348000000000" } }
          : s === "a_leads"
          ? "throw"
          : { data: { done: 1 }, error: null },
      calls,
      logs,
    ),
  );
  assertEquals(calls, ["automations", "unpark", "a_leads", "stale_answers", "qualified_leads", "setup_reminders", "round_emails", "next_actions", "escalate"]);
  assertEquals(res.status, 500);
  const body = await res.json();
  assertEquals(body.ok, false);
  assertEquals(body.steps.map((s: { ok: boolean }) => s.ok), [
    true,
    false,
    false,
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
  // Logs carry step names and counts only, never the error text.
  assert(logs.every((l) => !l.includes("+234") && !l.includes("boom")));
  assert(logs.some((l) => l.includes("step_failed step=unpark")));
  assert(logs.some((l) => l.includes("step_threw step=a_leads")));
});

Deno.test("#4847 M42: the next-action sweep runs after the setup reminders, and escalation runs last", () => {
  const steps = [...RUNNER_STEPS];
  assert(steps.indexOf("next_actions") > steps.indexOf("setup_reminders"));
  // [TEST-MOD #4847 M43] the round emails go before the sweep, so the round's task already says "email sent".
  assert(steps.indexOf("round_emails") > steps.indexOf("setup_reminders"));
  assert(steps.indexOf("round_emails") < steps.indexOf("next_actions"));
  assertEquals(steps[steps.length - 1], "escalate");
});

Deno.test("#4847 M42: a failing next-action sweep never stops escalation", async () => {
  const calls: RunnerStep[] = [];
  const res = await runRunner(
    req(),
    deps((s) => s === "next_actions" ? { data: null, error: { message: "timeout" } } : { data: { done: 0 }, error: null }, calls),
  );
  assertEquals(res.status, 500);
  assertEquals(calls[calls.length - 1], "escalate");
  const body = await res.json();
  assertEquals(body.steps.find((s: { step: string }) => s.step === "escalate").ok, true);
});
