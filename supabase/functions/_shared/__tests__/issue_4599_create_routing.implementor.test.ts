// MINGLA-INVARIANT: I-ARI-CREATE-NEVER-NO-TOOLS | issue #4599 | A message that asks to create something, typos included ("createan", "creat", "make me an event"), never takes the no-tools one-read lane and opens the guided setup; read-only questions ("how many events have I created") keep the fast lane.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ariDirectReadEligible } from "../ariDirectRead.ts";
import { classifyOfferingIntent, hasCreateCue } from "../ariFlows/index.ts";

function eligible(text: string, extra: Record<string, unknown> = {}): boolean {
  return ariDirectReadEligible({
    rolloutOn: true,
    source: "model",
    intent: "question",
    confidence: 0.9,
    difficultyReasons: [],
    deterministicReasons: [],
    text,
    ...extra,
  });
}

Deno.test("#4599 W3: create requests never take the no-tools direct read", () => {
  for (
    const text of [
      "can you createan event for me",
      "creat an event",
      "make me an event",
      "set up a party for saturday",
      "crate an event for friday",
    ]
  ) {
    assertEquals(eligible(text), false, text);
  }
  assertEquals(eligible("list my events", { wantsAction: true }), false);
  assertEquals(
    eligible("what's on this week", { startFlowHint: "create_event" }),
    false,
  );
});

Deno.test("#4599 W3: read-only questions keep the fast lane", () => {
  for (
    const text of [
      "how many events have I created",
      "list my brands",
      "who is the creator of this event",
      "what did I make last month",
      "is the make-up artist booked",
    ]
  ) {
    assert(eligible(text), text);
  }
});

Deno.test("#4599 W3: a typo'd create opens the guided setup", () => {
  assertEquals(
    classifyOfferingIntent("can you createan event for me"),
    "create_event",
  );
  assertEquals(classifyOfferingIntent("creat an event"), "create_event");
  assertEquals(classifyOfferingIntent("make me an event"), "create_event");
  assertEquals(classifyOfferingIntent("createa trip to Accra"), "create_trip");
  // Not creates.
  assertEquals(classifyOfferingIntent("how many events have I created"), null);
  assertEquals(classifyOfferingIntent("recreate the vibe of my event"), null);
  assertEquals(classifyOfferingIntent("a crate of drinks for the event"), null);
  assert(hasCreateCue("createan event"));
  assertEquals(hasCreateCue("the creator of the event"), false);
  assertEquals(hasCreateCue("make-up for the show"), false);
});
