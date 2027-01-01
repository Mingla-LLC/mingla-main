// Issue #5022: the loyalty round never fails the discount job, and an alert is
// marked sent only once its email went out.
// MINGLA-INVARIANT: I-5022-LOYALTY-ALERT-AFTER-EMAIL | issue #5022 | a loyalty alert is marked sent only after its email went out, so a failed email is tried again on the next tick
// FAILS-ON-REVERT: drop the try around deps.after and "a loyalty problem" fails;
// mark alerts before sending and "a failed email" fails; leave an alert without
// words and "every alert the database can raise" fails; drop the numbers and
// "messages that never went" fails.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createDiscountMaintenanceHandler } from "../index.ts";
import { runLoyaltyRound, TITLES } from "../loyaltyRound.ts";

type Call = [string, Record<string, unknown>];
const post = () => new Request("https://example.test", { method: "POST" });

Deno.test("the round empties the queue, does its care, emails and marks", async () => {
  const calls: Call[] = [];
  const batches = [20, 20, 3];
  const more = [true, false];
  const pages = [["a", "b"], ["c"], []];
  const subjects: string[] = [];
  const outcome = await runLoyaltyRound({
    rpc: (name, args) => {
      calls.push([name, args]);
      const data = name === "loyalty_run_queue"
        ? { ok: true, done: batches.shift(), failed: 0 }
        : name === "loyalty_head_starts"
        ? { ok: true, given: 25, more: more.shift() }
        : name === "loyalty_care_next"
        ? { ok: true, round: "round-1", cards: pages.shift() }
        : name === "loyalty_care"
        ? { ok: true }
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
    "loyalty_care_next",
    "loyalty_care",
    "loyalty_care_next",
    "loyalty_care",
    "loyalty_care_next",
    "loyalty_care",
    "loyalty_alerts_next",
    "loyalty_alerts_next",
  ]);
  assertEquals(calls.slice(5, 11).map((c) => c[1]), [
    { p_round: null },
    { p_cards: ["a", "b"] },
    { p_round: "round-1" },
    { p_cards: ["c"] },
    { p_round: "round-1" },
    { p_cards: null },
  ]);
  assertEquals(calls[12][1].p_sent, [7, 9]);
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
    "loyalty_care_next",
    "loyalty_care",
    "loyalty_alerts_next",
  ]);
  let clock = 0, batches = 0, starts = 0;
  const care: unknown[] = [];
  await runLoyaltyRound({
    rpc: (name, args) => {
      if (name === "loyalty_run_queue") batches += 1;
      if (name === "loyalty_head_starts") starts += 1;
      if (name === "loyalty_care") care.push(args.p_cards);
      return Promise.resolve({
        data: name === "loyalty_run_queue"
          ? { done: 20 }
          : name === "loyalty_head_starts"
          ? { more: true }
          : name === "loyalty_care_next"
          ? { round: "r", cards: ["card"] }
          : [],
        error: null,
      });
    },
    now: () => (clock += 15_000),
  });
  assertEquals([batches, starts], [3, 2]);
  // Out of time: the rest of the cards wait, the sweep and the night do not.
  assertEquals(care, [["card"], ["card"], null]);
});

Deno.test("with more cards than one tick has time for, the next tick goes on where it stopped", async () => {
  // Stands in for the database: taking a card puts it at the back.
  const waiting = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
    id,
    at: 0,
  }));
  let clock = 0, stamp = 0;
  const cared: string[] = [];
  const tick = () => {
    const round = ++stamp;
    return runLoyaltyRound({
      rpc: (name, args) => {
        if (name === "loyalty_care_next") {
          const cards = waiting.filter((c) => c.at < round)
            .sort((x, y) => x.at - y.at).slice(0, 1);
          for (const card of cards) card.at = ++stamp;
          return Promise.resolve({
            data: { round, cards: cards.map((c) => c.id) },
            error: null,
          });
        }
        if (name === "loyalty_care" && args.p_cards !== null) {
          const [id] = args.p_cards as string[];
          // This one always breaks. It must not keep the others waiting.
          if (id === "b") {
            return Promise.resolve({ data: null, error: { message: "slow" } });
          }
          cared.push(id);
        }
        return Promise.resolve({ data: [], error: null });
      },
      now: () => (clock += 10_000),
    });
  };
  const outcomes = [await tick(), await tick(), await tick()];
  assertEquals(cared, ["a", "c", "d", "e", "f", "g", "a"]);
  assertEquals(outcomes.map((o) => o.care), ["failed", "ok", "failed"]);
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

Deno.test("every alert the database can raise is emailed in words", async () => {
  const folder = new URL("../../../migrations/", import.meta.url);
  const sql = [...Deno.readDirSync(folder)].map((file) => file.name)
    .filter((name) => /_issue_5022_loyalty_\w+\.sql$/.test(name)).sort()
    .map((name) => Deno.readTextFileSync(new URL(name, folder))).join("\n");
  const nightly = sql.slice(
    sql.indexOf("FUNCTION public.loyalty_nightly_check"),
    sql.indexOf("FROM wrong w GROUP BY"),
  );
  const raised = [
    ...sql.matchAll(/loyalty_alert\('(\w+)'/g),
    ...nightly.matchAll(/SELECT '(\w+)'|THEN '(\w+)' ELSE '(\w+)' END/g),
  ].flatMap((match) => match.slice(1).filter(Boolean));
  const kinds = [...new Set(raised)].sort();
  assertEquals(kinds, Object.keys(TITLES).sort());

  let lines: string[] = [];
  await runLoyaltyRound({
    rpc: (name) =>
      Promise.resolve({
        data: name === "loyalty_alerts_next"
          ? kinds.map((kind, id) => ({ id, kind, brandId: "b", about: "x" }))
          : [],
        error: null,
      }),
    send: (input) => {
      lines = input.paragraphs.slice(1);
      return Promise.resolve({ attempted: 1, succeeded: 1, failed: 0 });
    },
    recipients: () => ["ops@example.test"],
  });
  assertEquals(lines.length, kinds.length);
  assertEquals(lines.filter((line) => /^\w+_\w+ /.test(line)), []);
});

Deno.test("messages that never went are emailed with the day's own numbers", async () => {
  const said: string[][] = [];
  await runLoyaltyRound({
    rpc: (name) =>
      Promise.resolve({
        data: name === "loyalty_alerts_next"
          ? [
            { id: 1, kind: "message_failed", about: "2030-01-02", brandId: null, detail: { failed: 192, expired: 501, refused: 7 } },
            { id: 2, kind: "message_waiting", about: "2030-01-03", brandId: null, detail: { waiting: 40, since: "2030-01-03T09:15:00.1+00:00" } },
          ]
          : null,
        error: null,
      }),
    send: (input) => {
      said.push(input.paragraphs);
      return Promise.resolve({ attempted: 1, succeeded: 1, failed: 0 });
    },
    recipients: () => ["ops@example.test"],
  });
  assertEquals(said, [[
    "Ids and codes only: look the brand up with loyalty_admin.",
    "Loyalty messages did not all go out · brand none · 2030-01-02 · 192 failed every try for two days, 501 never tried, 7 emails refused by the mail provider (the address, or our own sender settings)",
    "Loyalty messages have been waiting for over an hour · brand none · 2030-01-03 · 40 waiting, the oldest since 2030-01-03 09:15 UTC",
  ]]);
});
