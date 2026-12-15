// MINGLA-INVARIANT: I-ARI-INTENT-SKIPPED-WHEN-HINTS-CONFIDENT | issue #4599 | When the keyword hints already route the turn (a plain list of the host's own things or a bare greeting, no open or parked setup, no write in the words, no setup/request/readiness/Website hint) the intent model call is skipped, so a plain "List my events" turn makes at most 2 sequential model calls (main + follow-up); every other turn still waits for the intent read.
// MINGLA-INVARIANT: I-ARI-CLAIM-CHECK-WHEN-WORTH-CHECKING | issue #4599 | The model claim check runs on every reply that states anything, except a reply that only restates this turn's own successful reads on a turn with no write; a reply that is only questions or acknowledgements is checked only when a claim, money amount or chat object sits inside it.
//
// Measured (December, 98 turns): 3.3 model calls per turn; the intent read
// (~1.9 s) and the claim check (~1 s) ran on every turn, one after another.
//
// agent-chat has no end-to-end harness (index.ts serves on import), so this
// runs the turn's model steps through the same shared gates agent-chat uses
// (ariHintsConfident + readAriIntent, claimCheckWanted inside
// checkReplyClaims) with a fake provider, and pins the index.ts wiring by
// source.
//
// FAILS-ON-REVERT: without the confident-hints skip the intent call runs (3
// calls); with the old "check every reply" gate the claim check runs (4).

import {
  assert,
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AriTurnMeter } from "../ariTurnMeter.ts";
import {
  ariHintsConfident,
  collectAriIntentHints,
  readAriIntent,
} from "../ariIntentRead.ts";
import {
  checkReplyClaims,
  claimCheckWanted,
  hostAsksForWrite,
} from "../ariClaimCheck.ts";

const LIST_REPLY =
  "You have 3 events: Rooftop Social on Saturday 19 December (published), Lantern Room Jazz on Friday 25 December (draft) and Harmattan Club Brunch on Sunday 27 December (published).";

/** A fake provider at 1 s per call; every call is one sequential step. */
function fakeProvider(meter: AriTurnMeter, clock: { now: number }) {
  return <T>(value: T) => {
    meter.markModelCallStarted();
    clock.now += 1_000;
    return Promise.resolve(value);
  };
}

async function runListTurn(message: string): Promise<{
  calls: number;
  intentSkipped: boolean;
  wantsAction: boolean;
  claimChecked: boolean;
}> {
  const clock = { now: 0 };
  const meter = new AriTurnMeter({ startedAtMs: 0, now: () => clock.now });
  const provider = fakeProvider(meter, clock);
  // 1. The intent read, skipped when the hints are confident.
  const hints = collectAriIntentHints(message, null);
  const confident = ariHintsConfident({
    message,
    hints,
    openFlow: null,
    asksForWrite: hostAsksForWrite(message),
  });
  const intent = await readAriIntent({
    input: {
      message,
      snapshotText: null,
      openFlow: null,
      recentOwnerTurns: [],
      hints,
      toolNames: ["list_events"],
    },
    skip: confident ? "hints_confident" : null,
    confident,
    call: () =>
      provider({
        intent: "question",
        target: "list_events",
        confidence: 0.9,
        stated_values: {},
      }),
  });
  // 2. The main call reads list_events; 3. the follow-up answers.
  await provider({ functionCall: { name: "list_events", args: {} } });
  const reply = await provider(LIST_REPLY);
  // 4. The claim check, as agent-chat calls it on a read-only turn.
  let claimChecked = false;
  await checkReplyClaims({
    text: reply,
    hostMessage: message,
    intent: intent.read.intent,
    recentWrite: false,
    objects: [],
    evidence: [],
    askedWriteThisTurn: false,
    readBacked: true,
    call: async () => {
      claimChecked = true;
      return await provider({ claims: [] });
    },
  });
  const snapshot = meter.snapshot({ attemptStatus: "completed" });
  return {
    calls: snapshot.model_calls,
    intentSkipped: intent.source === "hints" &&
      intent.reason === "hints_confident",
    wantsAction: intent.read.wants_action === true,
    claimChecked,
  };
}

Deno.test("#4599 P11: a plain 'List my events' turn makes at most 2 sequential model calls", async () => {
  for (
    const message of [
      "List my events",
      "Show me my upcoming events",
      "What are my events?",
    ]
  ) {
    const turn = await runListTurn(message);
    assert(turn.intentSkipped, `intent skipped: ${message}`);
    assertEquals(turn.wantsAction, false, message);
    assertEquals(turn.claimChecked, false, message);
    assert(turn.calls <= 2, `${message}: ${turn.calls} model calls`);
  }
});

Deno.test("#4599 P11: only plain lists and greetings skip the intent read", () => {
  const confident = (message: string, openFlow = null) =>
    ariHintsConfident({
      message,
      hints: collectAriIntentHints(message, openFlow),
      openFlow,
      asksForWrite: hostAsksForWrite(message),
    });
  assertEquals(confident("List my events"), "list");
  assertEquals(confident("Hi"), "greeting");
  assertEquals(confident("Thanks!"), "greeting");
  for (
    const message of [
      "Create a free event for Saturday 19 December called Rooftop",
      "List my events and make a 10% code for the first one",
      "Set up my website",
      "What do I still need before I can sell tickets?",
      "Make FAVY10 10% off",
      "Help me set up my brand",
      "How do discounts work?",
    ]
  ) {
    assertEquals(confident(message), null, message);
  }
  // An open setup always waits for the model read.
  assertEquals(
    ariHintsConfident({
      message: "List my events",
      hints: collectAriIntentHints("List my events", null),
      openFlow: {
        flow_key: "create_event",
        status: "parked",
      } as never,
      asksForWrite: false,
    }),
    null,
  );
});

Deno.test("#4599 P11: the claim check runs only when the reply holds something worth checking", () => {
  const base = { intent: "question", recentWrite: false, objects: [] };
  // Only a question or an acknowledgement: skipped.
  for (
    const text of [
      "What date is it?",
      "Got it. What time does it start?",
      "Sure! Which brand is this for?",
      "  ",
    ]
  ) {
    assertEquals(claimCheckWanted({ ...base, text }), false, text);
  }
  // A number, date, money amount or claim: checked.
  for (
    const text of [
      "You have 3 events.",
      "It starts on Saturday 19 December.",
      "Tickets are ₦5,000.",
      "I've created FAVY10 for you.",
      "All set ✅",
      "Since I've created FAVY10 would you like me to share it?",
      "Want me to share the code, which is now live?",
      "Payouts go out weekly.",
    ]
  ) {
    assertEquals(claimCheckWanted({ ...base, text }), true, text);
  }
  // A read-backed list restates the read: skipped; a write claim is not.
  assertEquals(
    claimCheckWanted({ ...base, text: LIST_REPLY, readBacked: true }),
    false,
  );
  assertEquals(
    claimCheckWanted({
      ...base,
      text: "Your event is now live.",
      readBacked: true,
    }),
    true,
  );
  assertEquals(
    claimCheckWanted({
      ...base,
      text: "Tickets are ₦5,000.",
      readBacked: true,
    }),
    true,
  );
  // After a write, any statement is checked.
  assertEquals(
    claimCheckWanted({
      ...base,
      recentWrite: true,
      text: LIST_REPLY,
      readBacked: false,
    }),
    true,
  );
});

Deno.test("#4599 P11: agent-chat wires the skip, the read-backed gate and the new phases", () => {
  const chat = Deno.readTextFileSync(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertMatch(chat, /: intentHintsConfident\s+\? "hints_confident"/);
  assertMatch(chat, /skip: intentSkip,/);
  assertMatch(
    chat,
    /snapshotText: intentSkip \? null : await intentSnapshotPromise/,
  );
  assertMatch(chat, /askedWriteThisTurn,\s+readBacked,/);
  for (const phase of ["auth", "brief", "rollouts", "setup"]) {
    assertMatch(chat, new RegExp(`turnMeter\\.startPhase\\("${phase}"\\)`));
    assertMatch(chat, new RegExp(`turnMeter\\.endPhase\\("${phase}"\\)`));
  }
});
