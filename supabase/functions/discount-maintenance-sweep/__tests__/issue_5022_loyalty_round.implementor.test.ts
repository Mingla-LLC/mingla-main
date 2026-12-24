// Issue #5022: the loyalty round never fails the discount job, and an alert is
// marked sent only once its email went out.
// FAILS-ON-REVERT: drop the try around deps.after and "a loyalty problem" fails;
// mark alerts before sending and "a failed email" fails.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createDiscountMaintenanceHandler } from "../index.ts";
import { runLoyaltyRound } from "../loyaltyRound.ts";

type Call = [string, Record<string, unknown>];
const post = () => new Request("https://example.test", { method: "POST" });

Deno.test("the round empties the queue, does its care, emails and marks", async () => {
  const calls: Call[] = [];
  const batches = [20, 20, 3];
  const more = [true, false];
  const pages = ["card-5", null];
  const subjects: string[] = [];
  const outcome = await runLoyaltyRound({
    rpc: (name, args) => {
      calls.push([name, args]);
      const data = name === "loyalty_run_queue"
        ? { ok: true, done: batches.shift(), failed: 0 }
        : name === "loyalty_head_starts"
        ? { ok: true, given: 25, more: more.shift() }
        : name === "loyalty_care"
        ? { ok: true, next: pages.shift() }
        : name === "loyalty_alerts_next" &&
            (args.p_sent as number[]).length === 0
        ? [{ id: 9, kind: "refusals", brandId: "b", about: "x" }, {
          id: 7,
          kind: "stuck_note",
          brandId: "b",
          about: "y",
        }]
        : [];
      return Promise.resolve({ data, error: null });
    },
    send: (input) => {
      subjects.push(input.subject);
      assertEquals(input.paragraphs.length, 3);
      return Promise.resolve({ attempted: 1, succeeded: 1, failed: 0 });
    },
    recipients: () => ["ops@example.test"],
  });
  assertEquals(outcome, {
    queue: "ok",
    headStarts: "ok",
    care: "ok",
    alerts: "sent",
  });
  assertEquals(subjects, ["Loyalty needs a look (2)"]);
  assertEquals(calls.map((c) => c[0]), [
    "loyalty_run_queue",
    "loyalty_run_queue",
    "loyalty_run_queue",
    "loyalty_head_starts",
    "loyalty_head_starts",
    "loyalty_care",
    "loyalty_care",
    "loyalty_alerts_next",
    "loyalty_alerts_next",
  ]);
  assertEquals([calls[5][1], calls[6][1]], [{ p_after: null }, {
    p_after: "card-5",
  }]);
  assertEquals(calls[8][1].p_sent, [7, 9]);
});

Deno.test("a failed email leaves its alerts for the next tick", async () => {
  const sent: unknown[] = [];
  const outcome = await runLoyaltyRound({
    rpc: (name, args) => {
      if (name === "loyalty_alerts_next") sent.push(args.p_sent);
      return Promise.resolve({
        data: name === "loyalty_alerts_next"
          ? [{ id: 1, kind: "refusals", brandId: "b", about: "x" }]
          : { done: 0 },
        error: null,
      });
    },
    send: () => Promise.resolve({ attempted: 1, succeeded: 0, failed: 1 }),
    recipients: () => ["ops@example.test"],
  });
  assertEquals(outcome.alerts, "failed");
  assertEquals(sent, [[]]);
});

Deno.test("each step still runs when the one before it fails, and a long queue stops in time", async () => {
  const calls: string[] = [];
  const broken = await runLoyaltyRound({
    rpc: (name) => {
      calls.push(name);
      return Promise.resolve({ data: null, error: { message: "broken" } });
    },
  });
  assertEquals(broken, {
    queue: "failed",
    headStarts: "failed",
    care: "failed",
    alerts: "failed",
  });
  assertEquals(calls, [
    "loyalty_run_queue",
    "loyalty_head_starts",
    "loyalty_care",
    "loyalty_alerts_next",
  ]);
  let clock = 0, batches = 0, starts = 0;
  const after: unknown[] = [];
  await runLoyaltyRound({
    rpc: (name, args) => {
      if (name === "loyalty_run_queue") batches += 1;
      if (name === "loyalty_head_starts") starts += 1;
      if (name === "loyalty_care") after.push(args.p_after);
      return Promise.resolve({
        data: name === "loyalty_run_queue"
          ? { done: 20 }
          : name === "loyalty_head_starts"
          ? { more: true }
          : name === "loyalty_care" && !String(args.p_after).startsWith("ffff")
          ? { next: "card" }
          : [],
        error: null,
      });
    },
    now: () => (clock += 15_000),
  });
  assertEquals([batches, starts], [3, 2]);
  // Out of time: the rest of the cards wait, the sweep and the night do not.
  assertEquals(after, [null, "card", "ffffffff-ffff-ffff-ffff-ffffffffffff"]);
});

Deno.test("a loyalty problem never changes what the discount job answers, and a discount problem never stops loyalty", async () => {
  let ran = 0;
  const handler = (error: { message: string } | null, authorized = true) =>
    createDiscountMaintenanceHandler({
      authorize: () => authorized,
      rpc: () => Promise.resolve({ data: { notify: [] }, error }),
      send: () => Promise.resolve(),
      after: () => {
        ran += 1;
        return Promise.reject(new Error("loyalty broke"));
      },
    });
  const good = await handler(null)(post());
  assertEquals([good.status, await good.json()], [200, { ok: true, sent: 0 }]);
  assertEquals((await handler({ message: "x" })(post())).status, 500);
  assertEquals(ran, 2);
  assertEquals((await handler(null, false)(post())).status, 403);
  assertEquals(ran, 2);
});
