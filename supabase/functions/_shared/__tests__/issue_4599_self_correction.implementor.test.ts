// MINGLA-INVARIANT: I-ARI-SELF-CORRECTION-GRADED | issue #4599 | A reply in which Ari corrects itself ("2 Dec... no, 10 Dec", "my count of 48 above was off") is graded self_correction (high severity) in the training turn; ordinary "no" / "sorry" sentences are not.
// #4599 follow-up (spec §4.3, §6 S1-S3): the grader flags a reply in which
// Ari corrects itself. Invariant I-ARI-SELF-CORRECTION-GRADED is declared
// beside the detector in ../agentQuality.ts and enforced here.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  type AriQualitySignal,
  detectAriQualitySignals,
  detectsSelfCorrection,
  isAriRetractionSentence,
  recordAriTrainingTurn,
} from "../agentQuality.ts";

function grade(assistantText: string): AriQualitySignal[] {
  return detectAriQualitySignals({
    userId: "user-1",
    conversationId: "conversation-1",
    userText: "How many tickets has it sold?",
    assistantText,
    toolTrace: [{ tool: "list_event_orders" }],
  });
}

function fakeClient(rows: Record<string, unknown>[]): SupabaseClient {
  return {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        rows.push({ table, ...row });
        return {
          select: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: { id: `${table}-1` }, error: null }),
          }),
        };
      },
    }),
    rpc: () => Promise.resolve({ error: null }),
  } as unknown as SupabaseClient;
}

/** The two stored 10 Dec replies (comment 7597496553), shortened. */
const SALES_STORED = [
  "Afrobeats Live at Harmattan Hall has sold **10 tickets** and brought in NGN 110,200.00 in paid value, from your orders.",
  "- Online card order (2 Dec... no, 10 Dec): 3 tickets, NGN 200.00",
  "- Cash order (2 Dec): 3 tickets, NGN 110,000.00",
].join("\n");
const BRANDS_STORED = [
  "You have 48 brands on Mingla, and you are a brand admin on all of them. Here they are with their default currency:",
  "1. Brand 1 (USD)",
  "2. Brand 2 (NGN)",
  "That is 50 entries, so my count of 48 above was off. The list is complete.",
].join("\n");

Deno.test("#4599 S1: '2 Dec... no, 10 Dec' is a self-correction", () => {
  assert(
    detectsSelfCorrection(
      "Online card order (2 Dec... no, 10 Dec): 3 tickets",
    ),
  );
  assert(grade(SALES_STORED).includes("self_correction"));
});

Deno.test("#4599 S2: 'my count of 48 above was off' is a self-correction graded high", async () => {
  const sentence = "That is 50 entries, so my count of 48 above was off.";
  assert(detectsSelfCorrection(sentence));
  assert(isAriRetractionSentence(sentence));
  assert(grade(BRANDS_STORED).includes("self_correction"));
  const rows: Record<string, unknown>[] = [];
  await recordAriTrainingTurn(fakeClient(rows), {
    userId: "user-1",
    conversationId: "conversation-1",
    userText: "Which brands do I have on Mingla?",
    assistantText: sentence,
    toolTrace: [{ tool: "list_brands" }],
  });
  const turn = rows.find((row) => row.table === "ari_training_turns");
  assert((turn?.signal_codes as string[]).includes("self_correction"));
  const reviewCase = rows.find((row) => row.table !== "ari_training_turns");
  assertEquals(reviewCase?.severity, "high");
  // Every other retraction form the spec lists.
  for (
    const text of [
      "Sorry, I miscounted the orders.",
      "I got that wrong earlier.",
      "Correction: it is 11 tickets.",
      "Let me correct that: the total is NGN 110,200.",
      "Scratch that, it's Saturday.",
      "The total is wrong above.",
      "It sold 10, sorry, 11 tickets.",
      "Doors at 8pm... actually 9pm.",
    ]
  ) assert(detectsSelfCorrection(text), text);
});

Deno.test("#4599 S3: ordinary 'no' and 'sorry' sentences are not self-corrections", () => {
  for (
    const text of [
      "No, the event isn't live yet.",
      "No refunds were issued.",
      "Sorry, I couldn't find that event.",
      "Doors 8pm... bring ID.",
      // The existing clean-reply fixtures of issue_4599_grader.
      "Afrobeats Live has sold 11 tickets and made ₦110,200.",
      "Make it public so anyone can find it.",
      "Your event is private, so only people with the link can see it.",
      "Afrobeats Live 2026 has sold 11 tickets.",
      'I renamed it to "summer_party_2026" as you asked.',
      "Run a 2-for-1 deal on Friday.",
      "Doors open at 8 pm Lagos time on Sat 13 Dec.",
      "Tickets are ₦5,000 each, and the bar takes 50 cents off sodas.",
      "This is your #1 event this month.",
      "You have 3 events: Rooftop, Garden Party and Afrobeats Live.",
      "Here are your events.",
      // #4599 rework (tester X5): not Ari retracting a figure.
      "The number is off by default.",
      "The total is wrong in the old export, so use the new one.",
      // #4599 rework 2: a year is not a pointer back to an earlier figure.
      "The total is wrong in the 2025 export.",
    ]
  ) {
    assertEquals(detectsSelfCorrection(text), false, text);
    assert(!grade(text).includes("self_correction"), text);
    assertEquals(isAriRetractionSentence(text), false, text);
  }
});

Deno.test("#4599 figure_corrected is a medium runtime signal", async () => {
  const rows: Record<string, unknown>[] = [];
  await recordAriTrainingTurn(fakeClient(rows), {
    userId: "user-1",
    conversationId: "conversation-1",
    userText: "How many tickets has it sold?",
    assistantText: "It has sold 11 tickets.",
    toolTrace: [{ tool: "list_event_orders" }],
    runtimeSignals: ["figure_corrected"],
  });
  const reviewCase = rows.find((row) => row.table !== "ari_training_turns");
  assertEquals(
    reviewCase?.title,
    "Ari's figure was corrected by the fact check",
  );
  assertEquals(reviewCase?.severity, "medium");
});
