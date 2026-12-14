// #4847 M14 (S19.14 to S19.17, SC-29) — growth-tools-book's `qualify` action.
// MINGLA-INVARIANT: I-SCHEDULER-NEVER-SHOWS-GRADE | issue #4847 | the qualify answer carries questions and a
//   destination only; a grade or a score from the server never reaches the visitor.
// Hermetic: handleQualify over a scripted rpc.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleQualify, parseQualifyAnswers } from "./index.ts";

const SUB = "48470000-0000-4000-e000-000000000801";

Deno.test("answers are bounded: only question keys with short answer keys pass", () => {
  assertEquals(
    parseQualifyAnswers({
      rb_rev: "a",
      "Bad Key": "a",
      rb_book: "x".repeat(40),
      next: 3,
    }),
    { rb_rev: "a" },
  );
  assertEquals(parseQualifyAnswers(null), null);
  assertEquals(parseQualifyAnswers(["a"]), null);
});

Deno.test("SC-29 asks what is missing, then names a destination, never the grade", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const rpc = (_n: string, args: Record<string, unknown>) => {
    calls.push(args);
    return Promise.resolve({
      ok: true,
      status: 200,
      data: {
        questions: [],
        next: { kind: "slots", scheduler_key: "host-demo-30" },
        answers: { rb_rev: "a" },
        grade: "A",
        score: 50,
      },
    });
  };
  const res = await handleQualify({
    booking_icp: "restaurants",
    answers: { rb_rev: "a" },
    form_submission_id: SUB,
    country: "NG",
  }, rpc);
  const body = await res.json();
  assertEquals(res.status, 200);
  assertEquals(body, {
    questions: [],
    next: { kind: "slots", scheduler_key: "host-demo-30" },
    answers: { rb_rev: "a" },
  });
  assertEquals(
    "grade" in body || "score" in body,
    false,
    "the visitor never sees a grade",
  );
  assertEquals(calls[0], {
    p_booking_icp: "restaurants",
    p_answers: { rb_rev: "a" },
    p_form_submission: SUB,
    p_country: "NG",
  });
});

Deno.test("a bad ICP is refused; a server failure is 503 with no detail", async () => {
  const bad = await handleQualify(
    { booking_icp: "Restaurants!" },
    () => Promise.resolve({ ok: true, status: 200, data: {} }),
  );
  assertEquals(bad.status, 400);
  const down = await handleQualify(
    { booking_icp: "events" },
    () => Promise.resolve({ ok: false, status: 500, data: null }),
  );
  assertEquals(down.status, 503);
  assertEquals((await down.json()).error, "qualify_unavailable");
});
