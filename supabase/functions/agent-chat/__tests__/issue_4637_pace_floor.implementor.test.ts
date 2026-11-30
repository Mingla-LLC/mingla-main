// MINGLA-INVARIANT: I-ARI-PACE-DISPLAY-ONLY | issue #4637 | Pacing delays only presentation after the answer is ready; read/research/plan answers use the full floor, short turns use the short floor, and failures, rate limits, offline, Stop, confirmation, or superseded turns never wait.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariPaceDelayMs,
  ariPaceFloorMs,
  ariPaceTurnKind,
  holdAriLegacyJson,
  resolveAriPace,
} from "../../_shared/ariPace.ts";

Deno.test("#4637 pace defaults and no-wait outcomes", () => {
  const pace = resolveAriPace({});
  assertEquals(pace.first_word_floor_ms, 5_700);
  assertEquals(pace.short_floor_ms, 2_000);
  assertEquals(ariPaceFloorMs(pace, "answer"), 5_700);
  assertEquals(ariPaceFloorMs(pace, "short"), 2_000);
  for (
    const kind of [
      "failure",
      "rate_limit",
      "offline",
      "stop",
      "confirm",
      "superseded",
    ] as const
  ) assertEquals(ariPaceFloorMs(pace, kind), 0);
});

Deno.test("#4637 legacy hold waits only the missing display interval", async () => {
  assertEquals(
    ariPaceDelayMs({ startedAtMs: 1_000, nowMs: 4_000, floorMs: 5_700 }),
    2_700,
  );
  let slept = 0;
  const held = await holdAriLegacyJson({
    startedAtMs: 1_000,
    floorMs: 5_700,
    now: () => 4_000,
    sleep: (ms) => {
      slept = ms;
      return Promise.resolve();
    },
  });
  assertEquals(held, 2_700);
  assertEquals(slept, 2_700);
});

Deno.test("#4637 pace classification keeps checked work on full floor", () => {
  assertEquals(ariPaceTurnKind({ hasCheckedWork: true }), "answer");
  assertEquals(ariPaceTurnKind({ hasCheckedWork: false }), "short");
  assertEquals(
    ariPaceTurnKind({
      hasCheckedWork: true,
      classification: "pending_action_confirmation",
    }),
    "confirm",
  );
  assertEquals(
    ariPaceTurnKind({
      hasCheckedWork: true,
      classification: "workspace_read_failed",
    }),
    "failure",
  );
});

Deno.test("#4637 proposal pacing follows durable work, never post-confirm exemption", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  const pending = source.slice(
    source.indexOf("async function commitPendingTurnBase"),
  );
  const pacing = pending.slice(
    pending.lastIndexOf("const responsePace"),
    pending.lastIndexOf("args.meter.markFirstWordShown"),
  );
  assertEquals(pacing.includes("args.meter.hasPaceAnswerStep()"), true);
  assertEquals(
    pacing.includes('ariPaceFloorMs(responsePace, "confirm")'),
    false,
  );
  assertEquals(
    pending.indexOf("await holdAriLegacyJson") <
      pending.indexOf('"commit_agent_chat_assistant_turn"'),
    true,
  );
  assertEquals(
    pending.slice(
      pending.indexOf("await holdAriLegacyJson"),
      pending.indexOf('"commit_agent_chat_assistant_turn"'),
    ).includes("await assertAttemptRunning"),
    true,
  );
});
