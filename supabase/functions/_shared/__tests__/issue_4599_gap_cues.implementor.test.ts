// MINGLA-INVARIANT: I-ARI-READ-INSTRUCTION-NOT-FRUSTRATION | issue #4599 | An instruction to read the host's brief is not a frustration cue; only real not-listening phrasings are.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  classifyAriOwnerTurn,
  classifyAriReplyGaps,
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

// Production shape (G18, demo brand, paraphrased): the host said the crew
// headcount was not confirmed; Ari answered correctly and said it couldn't
// confirm it, which logged an "unconfirmed" gap.
Deno.test("#4599 B5: no unconfirmed gap when the host already said it is unconfirmed", () => {
  const reply =
    "You've made NGN 504,000 so far and 13 places are left before crew. I couldn't confirm the crew headcount, so check that number.";
  for (
    const ownerText of [
      "We've sold 42 of 60 places, but the crew and performer count is not confirmed yet. How much have we made and how many places are left?",
      "The performer numbers are unconfirmed. How many places are left?",
      "I don't know the crew number yet. How many places are left?",
    ]
  ) {
    const signals = classifyAriReplyGaps({
      replyText: reply,
      ownerText,
      hasRendition: false,
    });
    assertEquals(
      signals.some((signal) => signal.type === "unconfirmed"),
      false,
      ownerText,
    );
  }
});

Deno.test("#4599 B5: an unprompted 'I couldn't confirm' still logs", () => {
  const signals = classifyAriReplyGaps({
    replyText: "I couldn't confirm the refund policy for this event.",
    ownerText: "What's the refund policy for Friday?",
    hasRendition: false,
  });
  assertEquals(signals.some((signal) => signal.type === "unconfirmed"), true);
});
