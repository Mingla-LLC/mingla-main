// MINGLA-INVARIANT: I-ARI-READ-INSTRUCTION-NOT-FRUSTRATION | issue #4599 | An instruction to read the host's brief is not a frustration cue; only real not-listening phrasings are.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  classifyAriOwnerTurn,
  decideAriEscalation,
  detectAriFrustration,
} from "../ariGaps.ts";

// Production shape (G6, paraphrased, no PII): the host asked Ari to read a
// website design brief and propose a design.
const READ_BRIEF =
  "Please read my website design brief and propose a homepage design for the brand.";

Deno.test("#4599 B1: 'Please read my … brief' is not frustration", () => {
  const result = detectAriFrustration(READ_BRIEF);
  assertEquals(result.frustrated, false);
  assertEquals(result.strong, false);
  assertEquals(result.cues.includes("listen"), false);
  for (
    const text of [
      "Read my notes below and set up the event",
      "can you read what I attached and fill the venue in",
    ]
  ) {
    assertEquals(detectAriFrustration(text).frustrated, false, text);
  }
});

Deno.test("#4599 B1: real not-listening phrasings stay strong", () => {
  for (
    const text of [
      "did you even read my message",
      "you're not listening",
      "are you even listening",
      "listen to me, I said regular tickets",
      "read what I said",
    ]
  ) {
    const result = detectAriFrustration(text);
    assertEquals(result.strong, true, text);
    assertEquals(result.cues.includes("listen"), true, text);
  }
});

Deno.test("#4599 B1: the read-my-brief turn never escalates on its own", () => {
  const ownerSignals = classifyAriOwnerTurn({
    text: READ_BRIEF,
    priorOwnerTexts: [],
  });
  assertEquals(ownerSignals.some((s) => s.type === "frustration"), false);
  assertEquals(
    decideAriEscalation({ ownerSignals, recentGaps: [] }).escalate,
    false,
  );
});
