// MINGLA-INVARIANT: I-ARI-REASKED-QUESTION-ONCE | issue #4599 | A setup step asked again after unmatched words prints its question once, never twice.

import {
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { waitingText } from "../ariFlows/runner.ts";

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// Production shape (G1, paraphrased): the venue step was re-asked after the
// host attached a document, and the question appeared twice.
Deno.test("#4599 B2: a question title the card text already opens with is printed once", () => {
  const text = waitingText(
    {
      title: "Where is the venue?",
      text: "Where is the venue? Pick the address from the search below.",
    } as never,
    "other" as never,
  );
  assertEquals(count(text, "Where is the venue?"), 1);
  assertMatch(text, /^I didn't catch that as an answer to this step/);
});

Deno.test("#4599 B2: a title-only card keeps its 'We're on' line", () => {
  const text = waitingText(
    { title: "Opening hours", text: "Pick the days you open." } as never,
    "other" as never,
  );
  assertMatch(text, /We're on Opening hours:/);
  assertEquals(count(text, "Opening hours"), 1);
});

Deno.test("#4599 B2: a question title with different card text is still asked again", () => {
  const text = waitingText(
    { title: "Where is it?", text: "Search for the venue." } as never,
    "other" as never,
  );
  assertMatch(text, /Here's the question again: Where is it\?/);
});
